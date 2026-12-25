import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  applyPatches,
  buildReviewState,
  chunkMorphism,
  createMorphismRegistry,
  createSpacedAcronymsDefinition,
  defaultConfigForSchema,
  diffToPatches,
  isFieldVisible,
  parsePipelineSpec,
  renderReviewedText,
  runPipeline,
  serializePipelineSpec,
  setAllReviewItems,
  setReviewItemStep,
  toggleReviewItem,
  parseNumberInput,
  validateConfig,
  validatePatches,
  validatePipelineSpec,
  validateRegisteredPipeline,
  validateSpans,
  type ConfigSchema,
  type MorphismDefinition,
  type PipelineSpec,
} from '../dist/core/index.js'

test('registered plans normalize configs and report structural, missing and per-field failures', () => {
  const def = createSpacedAcronymsDefinition()
  const registry = createMorphismRegistry([def])
  const node = { id: 'one', morphismId: def.id, enabled: false, config: {}, timeoutMs: 250 }
  const spec = { version: 1, nodes: [node] }
  assert.deepEqual(validateRegisteredPipeline(spec, registry), {
    ok: true, value: { version: 1, nodes: [{ ...node, config: { catalogueRef: 'active', preselect: true } }] },
  })
  assert.deepEqual(node.config, {})
  assert.deepEqual(validateRegisteredPipeline({ version: 1, nodes: [node, node] }, registry), {
    ok: false, issues: [{ path: 'nodes[1].id', code: 'duplicate-node-id', params: { id: 'one' } }],
  })
  const invalid = { version: 1, nodes: [
    { ...node, morphismId: 'unknown' },
    { ...node, id: 'two', config: { preselect: 'yes' } },
  ] }
  assert.deepEqual(validateRegisteredPipeline(invalid, registry), { ok: false, issues: [
    { path: 'nodes[0].morphismId', code: 'missing-morphism', params: { id: 'unknown' } },
    { path: 'nodes[1].config.preselect', code: 'invalid-type', params: { expected: 'boolean' } },
  ] })
})

test('maxInstances includes disabled nodes and stops the entire run before any side effects', async () => {
  let calls = 0
  const counted: MorphismDefinition = {
    id: 'counted', label: 'Counted', execution: 'model', role: 'rewrite', schema: { fields: [] }, defaultConfig: {},
    run() { calls++; return { patches: [{ start: 0, end: 0, to: '!' }] } },
  }
  for (const maxInstances of [0, -1, 1.5, Infinity, NaN]) {
    assert.throws(() => createMorphismRegistry([{ ...counted, maxInstances }]), /positive integer/)
  }
  const registry = createMorphismRegistry([counted, { ...counted, id: 'limited', maxInstances: 2 }])
  const nodes = ['counted', 'limited', 'counted', 'limited'].map((morphismId, i) => ({
    id: `step-${i}`, morphismId, enabled: true, config: {},
  }))
  for (const enabled of [false, true]) {
    const spec: PipelineSpec = { version: 1, nodes: [...nodes, { ...nodes[1], id: 'extra', enabled, onError: 'skip' }] }
    const issues = [{ path: 'nodes[4].morphismId', code: 'max-instances', params: { id: 'limited', max: 2 } }]
    assert.deepEqual(validateRegisteredPipeline(spec, registry), { ok: false, issues })
    const trace = await runPipeline('input', spec, registry)
    assert.equal(calls, 0)
    assert.equal(trace.aborted, true)
    assert.equal(trace.output, 'input')
    assert.deepEqual(trace.steps.map(step => [step.nodeId, step.status, step.issues]), [['extra', 'invalid-config', issues]])
  }
  const valid: PipelineSpec = { version: 1, nodes }
  assert.equal(validateRegisteredPipeline(valid, registry).ok, true)
  assert.equal((await runPipeline('input', valid, registry)).output, '!!!!input')
  assert.equal(calls, 4)
})

test('validatePatches accepts valid patches, normalizes no-ops, and rejects invalid ranges/overlaps/surrogates', () => {
  // Valid adjacent patches + zero-width insertion adjacent to non-empty edit.
  const ok = validatePatches('hello world', [
    { start: 0, end: 0, to: '> ' },
    { start: 0, end: 5, to: 'Hello' },
    { start: 6, end: 11, to: 'World', preselect: false },
  ])
  assert.equal(ok.ok, true)
  if (ok.ok) {
    assert.equal(ok.patches.length, 3)
    assert.equal(ok.patches[0].preselect, true)
    assert.equal(ok.patches[2].preselect, false)
    assert.equal(applyPatches('hello world', ok.patches), '> Hello world')
  }

  // No-op replacement without advisories is stripped; with advisories becomes pure annotation.
  const noop = validatePatches('alpha beta', [
    { start: 0, end: 5, to: 'alpha' },
    { start: 6, end: 10, to: 'beta', meta: { advisories: [{ severity: 'warn', message: 'check beta' }] } },
  ])
  assert.equal(noop.ok, true)
  if (noop.ok) {
    assert.equal(noop.patches.length, 1)
    assert.equal(noop.patches[0].to, undefined)
    assert.equal(noop.patches[0].meta?.advisories?.[0].message, 'check beta')
  }

  // Reject out-of-bounds, reversed range, overlap, duplicate zero-width, and surrogate split.
  const badBounds = validatePatches('abc', [{ start: 0, end: 5, to: 'x' }])
  assert.equal(badBounds.ok, false)
  if (!badBounds.ok) assert.equal(badBounds.errors[0].code, 'out-of-bounds')

  const badRange = validatePatches('abc', [{ start: 2, end: 1, to: 'x' }])
  assert.equal(badRange.ok, false)
  if (!badRange.ok) assert.equal(badRange.errors[0].code, 'invalid-range')

  const badOverlap = validatePatches('abcdef', [
    { start: 0, end: 3, to: 'A' },
    { start: 2, end: 5, to: 'B' },
  ])
  assert.equal(badOverlap.ok, false)
  if (!badOverlap.ok) assert.equal(badOverlap.errors[0].code, 'unsorted-or-overlapping')

  const badDupZero = validatePatches('abcdef', [
    { start: 2, end: 2, to: 'X' },
    { start: 2, end: 2, to: 'Y' },
  ])
  assert.equal(badDupZero.ok, false)
  if (!badDupZero.ok) assert.equal(badDupZero.errors[0].code, 'duplicate-zero-width')

  // Emoji '😀' occupies UTF-16 indices 0..2; offset 1 splits the surrogate pair.
  const badSurrogate = validatePatches('😀 ok', [{ start: 0, end: 1, to: 'x' }])
  assert.equal(badSurrogate.ok, false)
  if (!badSurrogate.ok) assert.equal(badSurrogate.errors[0].code, 'surrogate-split')
})

test('diffToPatches performs lossless word-level diffs across CJK and English', () => {
  const before = '然后，然后先别提交，检查一下 github 接口。'
  const after = '先提交，检查一下 GitHub 接口。'
  const patches = diffToPatches(before, after)
  assert.ok(patches.length >= 2)
  assert.equal(applyPatches(before, patches), after)

  // Whitespace-only edit flagged in detail, and optionally skipped.
  const wsAll = diffToPatches('a  b', 'a b')
  assert.equal(applyPatches('a  b', wsAll), 'a b')
  assert.equal(wsAll[0].meta?.detail?.whitespaceOnly, true)
  const wsSkipped = diffToPatches('a  b', 'a b', { includeWhitespaceOnly: false })
  assert.deepEqual(wsSkipped, [])
})

test('linear pipeline chains acronym merge -> LLM rewrite with multi-advisory -> weak validator and supports step-by-step rollback', async () => {
  const acronymsDef = createSpacedAcronymsDefinition('ws-acronyms')

  const mockLlmDef: MorphismDefinition<{ readonly mode: string }> = {
    id: 'mock-llm-refine',
    label: 'Mock LLM Refine',
    role: 'rewrite',
    execution: 'model',
    schema: {
      fields: [
        {
          key: 'mode',
          type: 'enum',
          label: 'Mode',
          default: 'standard',
          options: [{ value: 'standard', label: 'Standard' }],
        },
      ],
    },
    defaultConfig: { mode: 'standard' },
    run(text) {
      // Rewrite overlapping both API and UI from step 1 into one reordered phrase,
      // plus alter an adjacent negation + number in one span.
      const next = text
        .replace('API 和 UI 设置', '接口与界面配置')
        .replace('别超过3次', '发2次')
      const patches = diffToPatches(text, next).map(patch => {
        const beforeSlice = text.slice(patch.start, patch.end)
        if (beforeSlice.includes('别') || beforeSlice.includes('3')) {
          return {
            ...patch,
            preselect: false,
            meta: {
              source: 'mock-llm',
              advisories: [
                { severity: 'warn' as const, code: 'negation-changed', message: '否定词发生变化' },
                { severity: 'warn' as const, code: 'number-changed', message: '数字由 3 变为 2' },
              ],
            },
          }
        }
        return { ...patch, meta: { source: 'mock-llm' } }
      })
      return { patches }
    },
  }

  const weakValidatorDef: MorphismDefinition<Record<string, unknown>> = {
    id: 'weak-validator',
    label: 'Weak Validator',
    role: 'validate',
    execution: 'local-deterministic',
    schema: { fields: [] },
    defaultConfig: {},
    run(text) {
      const idx = text.indexOf('绘画')
      return {
        patches: idx >= 0
          ? [{ start: idx, end: idx + 2, meta: { advisories: [{ severity: 'warn', code: 'homophone', message: '确认是否为「会话」' }] } }]
          : [],
        meta: [{ severity: 'warn', code: 'general-check', message: '本次口述包含潜在高风险改动，请通读核对。' }],
      }
    },
  }

  const registry = createMorphismRegistry([acronymsDef, mockLlmDef, weakValidatorDef])
  const spec: PipelineSpec = {
    version: 1,
    nodes: [
      { id: 'n1', morphismId: 'spaced-acronyms', enabled: true, config: { catalogueRef: 'ws-acronyms' } },
      { id: 'n2', morphismId: 'mock-llm-refine', enabled: true, config: { mode: 'standard' } },
      { id: 'n3', morphismId: 'weak-validator', enabled: true, config: {} },
    ],
  }

  // Verify JSON round-trip preserves execution behavior.
  const roundTripped = parsePipelineSpec(serializePipelineSpec(spec))
  assert.equal(roundTripped.ok, true)
  if (!roundTripped.ok) return

  const original = '打开 A P I 和 U I 设置，先别超过3次绘画通知。'
  const trace = await runPipeline(original, roundTripped.value, registry, {
    scopeId: 'ws-1',
    resolveRef(kind, id) {
      if (kind === 'acronyms' && id === 'ws-acronyms') {
        return { entries: [{ term: 'API', source: 'curated' }, { term: 'UI', source: 'curated' }] }
      }
      return undefined
    },
  })

  assert.equal(trace.aborted, false)
  // Step 1 produced active API & UI merges; step 2 saw clean API & UI!
  assert.equal(trace.steps[0].after, '打开 API 和 UI 设置，先别超过3次绘画通知。')
  // Step 2 applied the overlapping compound rewrite, while keeping the flagged negation+number patch preselect: false!
  assert.equal(trace.output, '打开 接口与界面配置，先别超过3次绘画通知。')

  const review = buildReviewState(trace)
  assert.equal(review.edits.length, 1)
  const compound = review.edits[0]
  // Compound block preserves all 3 ordered snapshots: original -> after step 1 -> after step 2!
  assert.equal(compound.steps.length, 3)
  assert.equal(compound.steps[0].text, 'A P I 和 U I 设置')
  assert.equal(compound.steps[1].text, 'API 和 UI 设置')
  assert.equal(compound.steps[2].text, '接口与界面配置')
  assert.equal(compound.activeStepIndex, 2)
  assert.equal(renderReviewedText(review), '打开 接口与界面配置，先别超过3次绘画通知。')

  // Step-by-step rollback: revert to step 1 keeps deterministic API & UI while undoing LLM rewrite!
  const rolledToStep1 = setReviewItemStep(review, compound.id, 1)
  assert.equal(renderReviewedText(rolledToStep1), '打开 API 和 UI 设置，先别超过3次绘画通知。')

  // Full toggle reverts to step 0 (original), then toggles back to step 2 (final).
  const rolledToOrig = toggleReviewItem(review, compound.id)
  assert.equal(renderReviewedText(rolledToOrig), original)
  const backToFinal = toggleReviewItem(rolledToOrig, compound.id)
  assert.equal(renderReviewedText(backToFinal), '打开 接口与界面配置，先别超过3次绘画通知。')

  // Unselected flagged suggestion preserves multiple advisories and can be explicitly enabled.
  assert.equal(review.suggestions.length, 1)
  assert.equal(review.suggestions[0].advisories.length, 2)
  assert.equal(review.suggestions[0].superseded, false)
  const acceptedRisky = toggleReviewItem(review, review.suggestions[0].id)
  assert.equal(renderReviewedText(acceptedRisky), '打开 接口与界面配置，先发2次绘画通知。')

  // Span annotation from step 3 mapped cleanly to '绘画', and passage note collected.
  assert.equal(review.annotations.length, 1)
  assert.equal(review.annotations[0].excerpt, '绘画')
  assert.equal(review.passageNotes.length, 1)
  assert.equal(review.passageNotes[0].meta.code, 'general-check')

  // Bulk restore all returns exact original text.
  assert.equal(renderReviewedText(setAllReviewItems(acceptedRisky, false)), original)
})

test('review state handles superseded suggestions, mutually exclusive conflicting suggestions, and annotation attachment', async () => {
  const step0: MorphismDefinition<Record<string, unknown>> = {
    id: 'step0',
    label: 'Step 0',
    role: 'validate',
    execution: 'local-deterministic',
    schema: { fields: [] },
    defaultConfig: {},
    run() {
      return { patches: [{ start: 0, end: 3, meta: { advisories: [{ severity: 'warn', message: 'watch foo' }] } }] }
    },
  }
  const cleanStep1: MorphismDefinition<Record<string, unknown>> = {
    id: 'step1',
    label: 'Step 1',
    role: 'rewrite',
    execution: 'local-deterministic',
    schema: { fields: [] },
    defaultConfig: {},
    run() {
      return {
        patches: [
          { start: 0, end: 3, to: 'FOO', preselect: false },
          { start: 4, end: 7, to: 'BAR1', preselect: false },
        ],
      }
    },
  }
  const step2: MorphismDefinition<Record<string, unknown>> = {
    id: 'step2',
    label: 'Step 2',
    role: 'rewrite',
    execution: 'local-deterministic',
    schema: { fields: [] },
    defaultConfig: {},
    run() {
      return {
        patches: [
          { start: 0, end: 3, to: 'Foo!', preselect: true },
          { start: 4, end: 7, to: 'BAR2', preselect: false },
        ],
      }
    },
  }

  const registry = createMorphismRegistry([step0, cleanStep1, step2])
  const trace = await runPipeline(
    'foo bar',
    {
      version: 1,
      nodes: [
        { id: 'n0', morphismId: 'step0', enabled: true, config: {} },
        { id: 'n1', morphismId: 'step1', enabled: true, config: {} },
        { id: 'n2', morphismId: 'step2', enabled: true, config: {} },
      ],
    },
    registry,
  )

  const review = buildReviewState(trace)
  // Annotation from step0 on 'foo' attached to step2's edit block on 'foo' -> 'Foo!'.
  assert.equal(review.edits.length, 1)
  assert.equal(review.edits[0].advisories.some(a => a.message === 'watch foo'), true)
  assert.equal(review.annotations.length, 0)

  // Suggestion on 'foo' is superseded and cannot be toggled on.
  const fooSug = review.suggestions.find(s => s.to === 'FOO')!
  assert.equal(fooSug.superseded, true)
  assert.equal(fooSug.supersededByNodeId, 'n2')
  assert.equal(toggleReviewItem(review, fooSug.id), review)

  // Suggestions BAR1 and BAR2 share a conflictGroupId and are mutually exclusive.
  const bar1 = review.suggestions.find(s => s.to === 'BAR1')!
  const bar2 = review.suggestions.find(s => s.to === 'BAR2')!
  assert.ok(bar1.conflictGroupId && bar1.conflictGroupId === bar2.conflictGroupId)

  const withBar1 = toggleReviewItem(review, bar1.id)
  assert.equal(renderReviewedText(withBar1), 'Foo! BAR1')
  const switchedToBar2 = toggleReviewItem(withBar1, bar2.id)
  assert.equal(renderReviewedText(switchedToBar2), 'Foo! BAR2')
  assert.equal(switchedToBar2.suggestions.find(s => s.id === bar1.id)?.enabled, false)
  assert.equal(switchedToBar2.suggestions.find(s => s.id === bar2.id)?.enabled, true)
})

test('pipeline honors missing morphism, invalid config, invalid patches, timeout, abort signal, and skip vs abort policy', async () => {
  const badPatchDef: MorphismDefinition<Record<string, unknown>> = {
    id: 'bad-patch',
    label: 'Bad Patch',
    role: 'rewrite',
    execution: 'local-deterministic',
    schema: { fields: [] },
    defaultConfig: {},
    run: () => ({ patches: [{ start: 0, end: 999, to: 'x' }] }),
  }
  const slowDef: MorphismDefinition<Record<string, unknown>> = {
    id: 'slow',
    label: 'Slow',
    role: 'rewrite',
    execution: 'async',
    schema: { fields: [] },
    defaultConfig: {},
    run: () => new Promise(resolve => setTimeout(() => resolve({ patches: [] }), 200)),
  }
  const upperDef: MorphismDefinition<Record<string, unknown>> = {
    id: 'upper',
    label: 'Upper',
    role: 'rewrite',
    execution: 'local-deterministic',
    schema: { fields: [{ key: 'prefix', type: 'string', label: 'Prefix', default: '', required: true }] },
    defaultConfig: { prefix: 'ok' },
    run: (_text, cfg) => ({ patches: [{ start: 0, end: 0, to: `${String(cfg.prefix)}:` }] }),
  }

  const registry = createMorphismRegistry([badPatchDef, slowDef, upperDef])

  // Default policy 'skip' gracefully skips missing, invalid-config, invalid-patches, and timeout, then runs valid node.
  const skipped = await runPipeline(
    'hi',
    {
      version: 1,
      nodes: [
        { id: 'disabled', morphismId: 'upper', enabled: false, config: { prefix: 'x' } },
        { id: 'missing', morphismId: 'does-not-exist', enabled: true, config: {} },
        { id: 'bad-cfg', morphismId: 'upper', enabled: true, config: { prefix: '' } },
        { id: 'bad-patch', morphismId: 'bad-patch', enabled: true, config: {} },
        { id: 'slow', morphismId: 'slow', enabled: true, config: {}, timeoutMs: 15 },
        { id: 'good', morphismId: 'upper', enabled: true, config: { prefix: 'GO' } },
      ],
    },
    registry,
  )
  assert.equal(skipped.aborted, false)
  assert.deepEqual(skipped.steps.map(s => s.status), [
    'disabled', 'missing', 'invalid-config', 'invalid-patches', 'timeout', 'applied',
  ])
  assert.equal(skipped.output, 'GO:hi')

  // Policy 'abort' halts pipeline immediately on error.
  const aborted = await runPipeline(
    'hi',
    {
      version: 1,
      nodes: [
        { id: 'missing', morphismId: 'does-not-exist', enabled: true, config: {}, onError: 'abort' },
        { id: 'good', morphismId: 'upper', enabled: true, config: { prefix: 'GO' } },
      ],
    },
    registry,
  )
  assert.equal(aborted.aborted, true)
  assert.equal(aborted.steps.length, 1)
  assert.equal(aborted.output, 'hi')

  // External AbortSignal cancels execution.
  const controller = new AbortController()
  controller.abort()
  const cancelled = await runPipeline(
    'hi',
    { version: 1, nodes: [{ id: 'good', morphismId: 'upper', enabled: true, config: { prefix: 'GO' } }] },
    registry,
    { signal: controller.signal },
  )
  assert.equal(cancelled.aborted, true)
  assert.equal(cancelled.steps[0].status, 'cancelled')
})

test('dynamic schema validates all field types, pure-data visibility, and pipeline specs with structured error codes', () => {
  const schema: ConfigSchema = {
    fields: [
      { key: 'enabled', type: 'boolean', label: 'Enabled', default: true },
      { key: 'count', type: 'number', label: 'Count', default: 3, min: 1, max: 10, integer: true },
      {
        key: 'mode',
        type: 'enum',
        label: 'Mode',
        default: 'fast',
        options: [{ value: 'fast', label: 'Fast' }, { value: 'strict', label: 'Strict' }],
      },
      {
        key: 'prompt',
        type: 'string',
        label: 'Prompt',
        default: '',
        required: true,
        minLength: 2,
        visibleWhen: { field: 'mode', equals: 'strict' },
      },
      { key: 'tags', type: 'stringList', label: 'Tags', default: [], maxItems: 2, itemMaxLength: 5 },
      { key: 'model', type: 'ref', refKind: 'model', label: 'Model', required: true, visibleWhen: { field: 'enabled', truthy: true } },
    ],
  }

  const defaults = defaultConfigForSchema(schema)
  assert.equal(isFieldVisible(schema.fields[3], defaults), false)
  assert.equal(isFieldVisible(schema.fields[3], { ...defaults, mode: 'strict' }), true)

  // Hidden required field `prompt` does not fail when mode === 'fast'.
  const valid = validateConfig(schema, { enabled: true, count: 5, mode: 'fast', tags: ['a', 'bb'], model: 'm1' })
  assert.equal(valid.ok, true)

  // Invalid cases emit consolidated structured error codes.
  const invalid = validateConfig(schema, {
    enabled: 'yes',
    count: 1.5,
    mode: 'unknown',
    tags: ['toolong', 'b', 'c'],
    extra: 1,
  })
  assert.equal(invalid.ok, false)
  if (!invalid.ok) {
    const codes = new Set(invalid.issues.map(i => i.code))
    assert.ok(codes.has('unknown-field'))
    assert.ok(codes.has('invalid-type'))
    assert.ok(codes.has('invalid-enum'))
    assert.ok(codes.has('too-long'))
  }

  // Pipeline spec validation rejects duplicate node IDs, wrong version, bad timeout, bad JSON.
  const badSpec = validatePipelineSpec({
    version: 2,
    nodes: [
      { id: 'a', morphismId: 'm', enabled: true, config: {}, timeoutMs: -1, onError: 'boom' },
      { id: 'a', morphismId: 'm', enabled: true, config: {} },
    ],
  })
  assert.equal(badSpec.ok, false)
  if (!badSpec.ok) {
    const codes = new Set(badSpec.issues.map(i => i.code))
    assert.ok(codes.has('invalid-version'))
    assert.ok(codes.has('duplicate-node-id'))
    assert.ok(codes.has('out-of-range'))
    assert.ok(codes.has('invalid-enum'))
  }
  const badJson = parsePipelineSpec('{not json')
  assert.equal(badJson.ok, false)
  if (!badJson.ok) assert.equal(badJson.issues[0].code, 'invalid-json')
})

test('zero-width boundary insertions shift adjacent suggestions without superseding or swallowing them', async () => {
  const suggest: MorphismDefinition<Record<string, unknown>> = {
    id: 'suggest',
    label: 'Suggest',
    role: 'rewrite',
    execution: 'local-deterministic',
    schema: { fields: [] },
    defaultConfig: {},
    run: () => ({
      patches: [
        { start: 0, end: 3, to: 'FOO', preselect: false },
        { start: 4, end: 7, to: 'BAR', preselect: false },
      ],
    }),
  }
  // Insert suffix right after [0, 3) at offset 3 AND prefix right before [4, 7) at offset 4.
  const insertBoundaries: MorphismDefinition<Record<string, unknown>> = {
    id: 'insert',
    label: 'Insert',
    role: 'rewrite',
    execution: 'local-deterministic',
    schema: { fields: [] },
    defaultConfig: {},
    run: () => ({
      patches: [
        { start: 3, end: 3, to: '!' },
        { start: 4, end: 4, to: '>>' },
      ],
    }),
  }

  const registry = createMorphismRegistry([suggest, insertBoundaries])
  const trace = await runPipeline(
    'foo bar',
    {
      version: 1,
      nodes: [
        { id: 's1', morphismId: 'suggest', enabled: true, config: {} },
        { id: 's2', morphismId: 'insert', enabled: true, config: {} },
      ],
    },
    registry,
  )

  assert.equal(trace.output, 'foo! >>bar')
  const review = buildReviewState(trace)
  const fooSug = review.suggestions.find(s => s.to === 'FOO')!
  const barSug = review.suggestions.find(s => s.to === 'BAR')!

  // Neither suggestion was superseded, and coordinates match exact 'foo' and 'bar' in 'foo! >>bar'!
  assert.equal(fooSug.superseded, false)
  assert.equal(barSug.superseded, false)
  assert.equal(trace.output.slice(fooSug.start, fooSug.end), 'foo')
  assert.equal(trace.output.slice(barSug.start, barSug.end), 'bar')

  const bothEnabled = toggleReviewItem(toggleReviewItem(review, fooSug.id), barSug.id)
  assert.equal(renderReviewedText(bothEnabled), 'FOO! >>BAR')
})

test('parseNumberInput keeps typed numbers inside the field bounds and rejects other text', () => {
  const units = { min: 4, max: 500, integer: true }
  assert.deepEqual(['60', '2', '9999', '48.6'].map(raw => parseNumberInput(units, raw)), [60, 4, 500, 49])
  assert.equal(parseNumberInput({ min: 0.5, max: 15 }, '2.5'), 2.5)
  for (const raw of ['', '  ', '-', 'abc', 'Infinity']) assert.equal(parseNumberInput(units, raw), undefined)
})

test('validateSpans rejects invalid bounds, overlaps, and surrogate splits while accepting adjacent spans', () => {
  assert.deepEqual(validateSpans('hello world', [{ start: 0, end: 5 }, { start: 5, end: 11 }]), {
    ok: true,
    spans: [{ start: 0, end: 5 }, { start: 5, end: 11 }],
  })
  assert.equal(validateSpans('abc', [{ start: 1, end: 1 }]).ok, false)
  assert.equal(validateSpans('abc', [{ start: 2, end: 1 }]).ok, false)
  assert.equal(validateSpans('abc', [{ start: 0, end: 4 }]).ok, false)
  assert.equal(validateSpans('abcdef', [{ start: 0, end: 4 }, { start: 3, end: 6 }]).ok, false)
  assert.equal(validateSpans('😀ok', [{ start: 0, end: 1 }]).ok, false)
})

test('chunkMorphism lifts patches across spans, coalesces boundary zero-width insertions, and respects abort', async () => {
  const prefixEach = chunkMorphism(
    (chunk) => ({
      patches: [{ start: 0, end: 0, to: '[' }, { start: chunk.length, end: chunk.length, to: ']' }],
      meta: [{ severity: 'info', message: chunk }],
    }),
    () => [{ start: 0, end: 3 }, { start: 3, end: 6 }],
  )
  const res = await prefixEach('abcdef', {})
  assert.equal(applyPatches('abcdef', res.patches), '[abc][def]')
  assert.equal(res.meta?.length, 2)

  // Empty span list is a pure no-op.
  const noop = await chunkMorphism(() => { throw new Error('must not run') }, () => [])('abc', {})
  assert.deepEqual(noop, { patches: [] })

  // Invalid spans reject explicitly.
  await assert.rejects(async () => chunkMorphism(() => ({ patches: [] }), () => [{ start: 2, end: 1 }])('abc', {}), /Invalid spans/)

  // Abort stops before invoking subsequent chunks.
  let seen = 0
  const ac = new AbortController()
  const aborting = chunkMorphism(
    () => { seen++; ac.abort(); return { patches: [] } },
    () => [{ start: 0, end: 3 }, { start: 3, end: 6 }],
  )
  await assert.rejects(async () => aborting('abcdef', {}, { signal: ac.signal }), /abort/i)
  assert.equal(seen, 1)
})
