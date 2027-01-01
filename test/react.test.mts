import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  buildReviewState,
  createMorphismRegistry,
  createSpacedAcronymsDefinition,
  diffToPatches,
  renderReviewedText,
  runPipeline,
  setAllReviewItems,
  toggleReviewItem,
  validateRegisteredPipeline,
  type MorphismDefinition,
  type PipelineSpec,
} from '../dist/core/index.js'
import {
  InlineTermReview,
  MORPHISMS_DEFAULT_CSS,
  MorphismsPrimitivesProvider,
  PipelineEditor,
  RewriteReview,
  SchemaConfigForm,
  type MorphismsPrimitives,
  type PrimitiveActionMenuProps,
  type PrimitiveSwitchProps,
} from '../dist/react/index.js'

const pkgRoot = resolve(fileURLToPath(new URL('..', import.meta.url)))

test('inline term choices show both spellings once at each original offset, including unselected aliases', () => {
  const text = '🙂 github 和米奥林。'
  const items = [{ start: 3, end: 9, to: 'GitHub' }, { start: 11, end: 14, to: 'Miorin' }]
  const render = (selection: Set<number>, changes = items) => renderToStaticMarkup(React.createElement(InlineTermReview, {
    text, items: changes, isSelected: item => selection.has(item.start), onToggle: () => assert.fail(),
    previousLabel: 'Previous', nextLabel: 'Next',
  }))
  const markup = render(new Set([3]))
  assert.match(markup, /data-term-start="3" aria-pressed="true"/)
  assert.match(markup, /data-term-start="11" aria-pressed="false"/)
  assert.equal(markup.replace(/<[^>]+>/g, ''), '🙂 github→GitHub 和米奥林→Miorin。1 / 2')
  assert.match(render(new Set([11])), /data-term-start="11" aria-pressed="true"/)
  assert.throws(() => render(new Set(), items.toReversed()), /overlaps or precedes/)
})

test('adding a third pass reuses the menu, config form, reorder controls, JSON replay and undo', async () => {
  const seen: string[] = []
  const model: MorphismDefinition = {
    id: 'model', label: 'Model', role: 'rewrite', execution: 'model', maxInstances: 1,
    schema: { fields: [] }, defaultConfig: {},
    run(text) { seen.push(text); return { patches: [] } },
  }
  const spacing: MorphismDefinition<{ digits: boolean }> = {
    id: 'spacing', label: 'Espacement', role: 'rewrite', execution: 'local-deterministic', maxInstances: 1,
    schema: { fields: [{ type: 'boolean', key: 'digits', label: 'Inclure les chiffres', default: false }] },
    defaultConfig: { digits: false },
    run(text, { digits }) {
      const pattern = digits ? /(?<=[A-Za-z0-9])(?=\p{Script=Han})/gu : /(?<=[A-Za-z])(?=\p{Script=Han})/gu
      return { patches: Array.from(text.matchAll(pattern), m => ({ start: m.index, end: m.index, to: ' ' })) }
    },
  }
  const registry = createMorphismRegistry([{ ...createSpacedAcronymsDefinition(), maxInstances: 1 }, model, spacing])
  const nodes = ['spaced-acronyms', 'model'].map(id => ({ id, morphismId: id, enabled: id !== 'model', config: {} }))
  const menu = renderToStaticMarkup(React.createElement(PipelineEditor, {
    spec: { version: 1, nodes }, registry, onChange: () => {}, messages: { addMorphism: 'Ajouter' },
  }))
  assert.match(menu, /Ajouter/)
  assert.match(menu, /<option value="spacing">Espacement/)
  assert.doesNotMatch(menu, /<option value="(model|spaced-acronyms)"/)
  let config: Record<string, unknown> = {}
  let field: PrimitiveSwitchProps | undefined
  const form = renderToStaticMarkup(React.createElement(MorphismsPrimitivesProvider, {
    primitives: { Switch: props => { field = props; return null } },
  }, React.createElement(SchemaConfigForm, {
    schema: spacing.schema, value: config, onChange: next => { config = next },
  })))
  assert.match(form, /Inclure les chiffres/)
  assert.ok(field)
  assert.equal(field.checked, false)
  field.onChange(true)
  assert.deepEqual(config, { digits: true })

  let spec: PipelineSpec = { version: 1, nodes: [
    nodes[0], { ...nodes[1], enabled: true }, { id: 'new', morphismId: 'spacing', enabled: true, config },
  ] }
  const input = '请查 A P I 和 GitHub文档第2页。'
  async function replay() {
    const checked = validateRegisteredPipeline(JSON.parse(JSON.stringify(spec)), registry)
    assert.ok(checked.ok)
    const trace = await runPipeline(input, checked.value, registry, {
      resolveRef: () => ({ entries: [{ term: 'API', source: 'curated' }] }),
    })
    assert.equal(trace.output, '请查 API 和 GitHub 文档第2 页。')
    const state = buildReviewState(trace)
    assert.equal(state.edits.length, 3)
    assert.equal(renderReviewedText(toggleReviewItem(state, state.edits[1].id)), '请查 API 和 GitHub文档第2 页。')
    assert.equal(renderReviewedText(setAllReviewItems(state, false)), input)
  }
  await replay()
  const menus: PrimitiveActionMenuProps[] = []
  const full = renderToStaticMarkup(React.createElement(MorphismsPrimitivesProvider, {
    primitives: { ActionMenu: props => { menus.push(props); return null } },
  }, React.createElement(PipelineEditor, {
    spec, registry, onChange: next => { spec = next }, messages: { moveUp: 'Monter' },
  })))
  assert.doesNotMatch(full, /tm-pipeline-add/)
  assert.match(full, /Espacement/)
  assert.deepEqual(menus.map(menu => menu.actions.map(action => [action.label, Boolean(action.disabled)])), [
    [['Monter', true], ['Move down', false], ['Remove', false]],
    [['Monter', false], ['Move down', false], ['Remove', false]],
    [['Monter', false], ['Move down', true], ['Remove', false]],
  ])
  menus[2].onSelect('up')
  assert.deepEqual(spec.nodes.map(n => n.id), ['spaced-acronyms', 'new', 'model'])
  await replay()
  assert.deepEqual(seen, ['请查 API 和 GitHub文档第2页。', '请查 API 和 GitHub 文档第2 页。'])
})

function walkFiles(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) out.push(...walkFiles(full))
    else out.push(full)
  }
  return out
}

test('PipelineEditor renders ordered track, badges, expanded config forms, and read-only placeholder for unregistered morphisms', () => {
  const customPass: MorphismDefinition<{ readonly strict: boolean }> = {
    id: 'custom-pass',
    label: 'Custom pass',
    role: 'validate',
    execution: 'local-deterministic',
    schema: { fields: [{ key: 'strict', type: 'boolean', label: 'Strict mode', default: true }] },
    defaultConfig: { strict: true },
    run: () => ({ patches: [] }),
  }
  const registry = createMorphismRegistry([createSpacedAcronymsDefinition('default'), customPass])
  const spec: PipelineSpec = {
    version: 1,
    nodes: [
      { id: 'n1', morphismId: 'spaced-acronyms', enabled: true, config: { catalogueRef: 'default', preselect: true } },
      { id: 'n2', morphismId: 'unknown-plugin-pass', enabled: true, config: { secretFlag: 42 } },
      { id: 'n3', morphismId: 'custom-pass', enabled: true, config: { strict: true } },
    ],
  }

  const html = renderToStaticMarkup(
    React.createElement(PipelineEditor, {
      spec,
      registry,
      locale: 'zh',
      onChange: () => {},
    }),
  )

  assert.match(html, /Spaced acronyms/)
  assert.match(html, /本地确定性/)
  assert.match(html, /改写/)
  assert.match(html, /Custom pass/)
  assert.match(html, /校验/)
  // Enabled nodes with schema fields expand sub-options by default; disabled nodes hide them.
  assert.match(html, /Strict mode/)
  // Unregistered morphism rendered as read-only placeholder preserving original JSON config.
  assert.match(html, /data-missing="true"/)
  assert.match(html, /未注册算子: unknown-plugin-pass/)
  assert.match(html, /&quot;secretFlag&quot;: 42/)

  const disabledHtml = renderToStaticMarkup(
    React.createElement(PipelineEditor, {
      spec: { version: 1, nodes: [{ ...spec.nodes[2], enabled: false }] },
      registry,
      locale: 'en',
      onChange: () => {},
    }),
  )
  assert.match(disabledHtml, /Validate/)
  assert.doesNotMatch(disabledHtml, /Strict mode/)
  assert.doesNotMatch(disabledHtml, /tm-schema-form/)

  // Adding a morphism appends it at the end of the pipeline.
  const modelDef: MorphismDefinition = {
    id: 'model', label: 'Model', role: 'rewrite', execution: 'model', maxInstances: 1,
    schema: { fields: [] }, defaultConfig: {}, run: () => ({ patches: [] }),
  }
  const addRegistry = createMorphismRegistry([createSpacedAcronymsDefinition('default'), customPass, modelDef])
  let updated: PipelineSpec = {
    version: 1,
    nodes: [
      { id: 'acronyms', morphismId: 'spaced-acronyms', enabled: true, config: {} },
      { id: 'model', morphismId: 'model', enabled: true, config: {} },
    ],
  }
  const menus: PrimitiveActionMenuProps[] = []
  renderToStaticMarkup(
    React.createElement(MorphismsPrimitivesProvider, {
      primitives: { ActionMenu: props => { menus.push(props); return null } },
    }, React.createElement(PipelineEditor, {
      spec: updated,
      registry: addRegistry,
      locale: 'en',
      onChange: next => { updated = next },
    })),
  )
  const add = menus.find(menu => menu.kind === 'add')
  assert.equal(add?.label, 'Add pass')
  add.onSelect('custom-pass')
  assert.deepEqual(updated.nodes.map(node => node.morphismId), ['spaced-acronyms', 'model', 'custom-pass'])
})

test('SchemaConfigForm respects pure-data visibleWhen and formats localized validation errors', () => {
  const def = createSpacedAcronymsDefinition('default')
  const html = renderToStaticMarkup(
    React.createElement(SchemaConfigForm, {
      schema: { fields: [...def.schema.fields,
        { key: 'labels', label: 'Labels', type: 'stringList', default: [], visibleWhen: { field: 'preselect', equals: true } },
        { key: 'hidden', label: 'Hidden', type: 'string', default: '', visibleWhen: { field: 'preselect', equals: false } },
      ] },
      value: { catalogueRef: 'default', labels: ['DSH'], preselect: true },
      resolveRefOptions: kind => kind === 'acronyms' ? [{ value: 'default', label: 'CS/AI Default' }] : [],
      issues: [{ path: 'labels', code: 'too-long', params: { max: 500 } }],
      locale: 'zh',
      onChange: () => {},
    }),
  )

  assert.match(html, /CS\/AI Default/)
  assert.match(html, /DSH/)
  assert.doesNotMatch(html, /Hidden/)
  assert.match(html, /不能超过 500/)
})

test('RewriteReview renders compound step-by-step rollback buttons, advisories, suggestions, annotations, and custom primitives', async () => {
  const acronymsDef = createSpacedAcronymsDefinition('ws')
  const llmDef: MorphismDefinition<Record<string, unknown>> = {
    id: 'llm',
    label: 'LLM Polish',
    role: 'rewrite',
    execution: 'model',
    schema: { fields: [] },
    defaultConfig: {},
    run(text) {
      const next = text.replace('API 设置', '接口配置').replace('别发', '发送')
      return {
        patches: diffToPatches(text, next).map(p =>
          text.slice(p.start, p.end).includes('别')
            ? { ...p, preselect: false, meta: { advisories: [{ severity: 'warn', message: '否定词改动' }] } }
            : p,
        ),
        meta: [{ severity: 'warn', message: '建议通读核对' }],
      }
    },
  }
  const validatorDef: MorphismDefinition<Record<string, unknown>> = {
    id: 'val',
    label: 'Validator',
    role: 'validate',
    execution: 'local-deterministic',
    schema: { fields: [] },
    defaultConfig: {},
    run(text) {
      const idx = text.indexOf('绘画')
      return {
        patches: idx >= 0 ? [{ start: idx, end: idx + 2, meta: { advisories: [{ severity: 'warn', message: '确认是否为会话' }] } }] : [],
      }
    },
  }

  const registry = createMorphismRegistry([acronymsDef, llmDef, validatorDef])
  const trace = await runPipeline(
    '打开 A P I 设置，别发绘画通知。',
    {
      version: 1,
      nodes: [
        { id: 's1', morphismId: 'spaced-acronyms', enabled: true, config: { catalogueRef: 'ws' } },
        { id: 's2', morphismId: 'llm', enabled: true, config: {} },
        { id: 's3', morphismId: 'val', enabled: true, config: {} },
      ],
    },
    registry,
    { resolveRef: () => ({ entries: [{ term: 'API', source: 'curated' }] }) },
  )
  const reviewState = buildReviewState(trace)

  // Render with custom injected host primitives to verify pluggable contract.
  const customPrimitives: Partial<MorphismsPrimitives> = {
    Badge: ({ children, tone }) => React.createElement('span', { 'data-host-badge': tone ?? 'neutral' }, children),
  }

  const html = renderToStaticMarkup(
    React.createElement(
      MorphismsPrimitivesProvider,
      { primitives: customPrimitives },
      React.createElement(RewriteReview, {
        state: reviewState,
        locale: 'zh',
        onChange: () => {},
      }),
    ),
  )

  // Passage note, compound step rollback buttons, risky suggestion advisory, annotation, and custom badge rendered.
  assert.match(html, /data-host-badge="warn"/)
  assert.match(html, /建议通读核对/)
  assert.match(html, /原文: A P I 设置/)
  assert.match(html, /步 1 · s1: API 设置/)
  assert.match(html, /步 2 · s2: 接口配置/)
  assert.match(html, /否定词改动/)
  assert.match(html, /确认是否为会话/)
})

test('built dist maintains zero runtime dependencies, zero DSH references, and zero Node ambient type leaks', () => {
  const pkg = JSON.parse(readFileSync(join(pkgRoot, 'package.json'), 'utf8')) as { dependencies?: unknown }
  assert.equal(pkg.dependencies, undefined)

  const distFiles = walkFiles(join(pkgRoot, 'dist'))
  assert.ok(distFiles.some(file => file.endsWith('/core/index.js')))
  assert.ok(distFiles.some(file => file.endsWith('/react/index.js')))

  for (const file of distFiles) {
    const content = readFileSync(file, 'utf8')
    assert.doesNotMatch(content, /@deepseek-ai\//, `DSH ref leaked into ${file}`)
    assert.doesNotMatch(content, /\/\/\/\s*<reference types="node"/, `Node reference leaked into ${file}`)
    assert.doesNotMatch(content, /\bnode:fs\b|\bBuffer\b|\bNodeJS\b/, `Node ambient leaked into ${file}`)
    if (file.includes('/dist/core/')) {
      assert.doesNotMatch(content, /from ['"]react['"]/, `React leaked into core file ${file}`)
    }
  }
})

test('default badge pill opts out of host smooth corner-shape', () => {
  const badgeRule = MORPHISMS_DEFAULT_CSS.match(/\.tm-badge\{([^}]*)\}/)
  assert.ok(badgeRule, 'expected .tm-badge rule in MORPHISMS_DEFAULT_CSS')
  assert.match(badgeRule[1], /border-radius:\s*999px/)
  assert.match(badgeRule[1], /corner-shape:\s*round/)
})
