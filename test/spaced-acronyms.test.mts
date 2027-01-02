import assert from 'node:assert/strict'
import { test } from 'node:test'
import { resolveDefaultAcronyms } from '@miorin/cs-ai-acronyms'
import {
  applyPatches,
  createMorphismRegistry,
  createSpacedAcronymsDefinition,
  matchSpacedAcronyms,
  runPipeline,
  spacedAcronymsMorphism,
  validateConfig,
  type AcronymView,
} from '../dist/core/index.js'

const defaultCatalogue = resolveDefaultAcronyms({
  extraLayers: [
    { source: 'workspace', entries: ['DSH', 'ACP'] },
  ],
})

function merge(text: string, catalogue = defaultCatalogue): string {
  return applyPatches(text, matchSpacedAcronyms(text, catalogue))
}

test('merges uppercase, mixed-case, and alphanumeric acronyms with preselect: true and explicit metadata', () => {
  const input = '用 A P I 调 D S H，部署 L L M 和 R A G，开启 I o T、N V M E、I P V 6 与 K 8 S，换一个 I P 看看 U I。'
  const patches = matchSpacedAcronyms(input, defaultCatalogue)

  assert.equal(
    applyPatches(input, patches),
    '用 API 调 DSH，部署 LLM 和 RAG，开启 IoT、NVMe、IPv6 与 K8s，换一个 IP 看看 UI。',
  )
  assert.ok(patches.every(p => p.preselect === true))

  const dshPatch = patches.find(p => p.to === 'DSH')!
  assert.equal(dshPatch.meta?.source, 'workspace')
  assert.equal(dshPatch.meta?.ruleKey, 'd s h')

  const apiPatch = patches.find(p => p.to === 'API')!
  assert.equal(apiPatch.meta?.ruleKey, 'a p i')
})

test('supports exact mixed-case and CJK-context lowercase (>= 3 chars) while rejecting article-swallowing mixed case', () => {
  assert.equal(merge('检查 i O S 和 g R P C 与 I P v 6 还有 K 8 s'), '检查 iOS 和 gRPC 与 IPv6 还有 K8s')
  assert.equal(merge('检查 d s h 的 a p i 并配置 k 8 s 集群'), '检查 DSH 的 API 并配置 K8s 集群')
  // English lowercase article 'a' before uppercase 'C P' must NEVER merge into ACP.
  assert.equal(merge('a C P problem'), 'a C P problem')
  assert.equal(merge('a P I value'), 'a P I value')
  // Lowercase article 'a' before full uppercase acronym 'C L I' is allowed!
  assert.equal(merge('a C L I tool'), 'a CLI tool')
  // Uppercase acronym followed by lowercase article 'a' is allowed!
  assert.equal(merge('Give the A P I a try'), 'Give the API a try')
  // Lowercase next to Latin word must not merge.
  assert.equal(merge('check the a p i endpoint'), 'check the a p i endpoint')
})

test('disabled acronyms stay as protective Trie masks so disabling iOS/vLLM/gRPC never degrades into i OS / v LLM / g RPC', () => {
  const muted = resolveDefaultAcronyms({
    extraLayers: [
      { source: 'workspace', disabled: ['iOS', 'vLLM', 'gRPC'] },
    ],
  })
  assert.equal(merge('测试 i O S、v L L M 和 g R P C', muted), '测试 i O S、v L L M 和 g R P C')
  assert.equal(merge('测试 I O S 和 O S', muted), '测试 I O S 和 OS')
})

test('Guard 1 (whole-run) rejects truncating longer uppercase, lowercase, and trailing-digit runs', () => {
  assert.equal(merge('M A P I'), 'M A P I')
  assert.equal(merge('A P I S'), 'A P I S')
  assert.equal(merge('A C P I'), 'A C P I')
  // Lowercase whole-run guard blocks `m a p i` -> `m API`.
  assert.equal(merge('检查 m a p i 接口'), '检查 m a p i 接口')
  // Digit-ending whole-run guard blocks `I P V 6 4` and `S 3 2`.
  assert.equal(merge('支持 I P V 6 4 和 S 3 2'), '支持 I P V 6 4 和 S 3 2')
  // Pure-letter acronym followed by a quantity digit is NOT blocked.
  assert.equal(merge('用 A P I 2 个接口'), '用 API 2 个接口')
  // Conservative known trade-off: sentence-initial capital `A` + `C P U` is conservatively left alone.
  assert.equal(merge('A C P U core'), 'A C P U core')
})

test('Guard 3 rejects tabs and multi-space column alignment while accepting single horizontal space', () => {
  assert.equal(merge('A\tP\tI'), 'A\tP\tI')
  assert.equal(merge('A    P    I'), 'A    P    I')
  assert.equal(merge('A  P  I'), 'A  P  I')
  assert.equal(merge('A\u00A0P\u00A0I'), 'API')
})

test('Guard 4 skips fenced code blocks, inline code, URLs, paths, operators, and accepts quotes/brackets/U+FFFC', () => {
  const md = [
    '正文里的「A P I」和“D S H”以及 [H T T P S] 要合。',
    '```ts',
    'const x = "A P I and D S H"',
    'const tick = `inline` // A P I',
    '```',
    '行内代码 `A P I` 和 ``D S H `x` `` 不改。',
    '路径 /A P I、x = A P I、A P I()、A P I.js、https://example.com/A P I 均跳过。',
    '查看《https://example.com/a/b》与《A P I》文档。',
    '芯片\ufffcA P I\ufffc后正常合并。',
  ].join('\n')

  const expected = [
    '正文里的「API」和“DSH”以及 [HTTPS] 要合。',
    '```ts',
    'const x = "A P I and D S H"',
    'const tick = `inline` // A P I',
    '```',
    '行内代码 `A P I` 和 ``D S H `x` `` 不改。',
    '路径 /A P I、x = A P I、A P I()、A P I.js、https://example.com/A P I 均跳过。',
    '查看《https://example.com/a/b》与《API》文档。',
    '芯片\ufffcAPI\ufffc后正常合并。',
  ].join('\n')

  assert.equal(merge(md), expected)
})

test('Guard 4 context clauses block option/key/keep-space wording without over-blocking 请选择', () => {
  assert.equal(merge('请选择 A I 模型，然后选择 A P I 密钥'), '请选择 AI 模型，然后选择 API 密钥')
  assert.equal(merge('在选项 A I 之间切一下'), '在选项 A I 之间切一下')
  assert.equal(merge('按键 C I 分别触发'), '按键 C I 分别触发')
  assert.equal(merge('这里保留空格写 A P I 不要连写'), '这里保留空格写 A P I 不要连写')
  // Previous clause ended with punctuation — next clause should still merge!
  assert.equal(merge('上面是选项说明。下面打开 A P I 设置。'), '上面是选项说明。下面打开 API 设置。')
})

test('Guard 4 protects high-risk 2-letter acronyms containing A or I in English prose while merging CJK and tech phrases', () => {
  // Dangerous English prose cases — MUST stay untouched.
  assert.equal(merge('Option A I think is best'), 'Option A I think is best')
  assert.equal(merge('Grade A I got yesterday'), 'Grade A I got yesterday')
  assert.equal(merge('Plan A I made earlier'), 'Plan A I made earlier')
  assert.equal(merge('From A I saw the issue'), 'From A I saw the issue')
  assert.equal(merge('Choose A I prefer it'), 'Choose A I prefer it')

  // Safe CJK mixed and clear technical English phrases — MUST merge.
  assert.equal(merge('打开 A I 设置，修改 U I，换一个 I P，查看 I D'), '打开 AI 设置，修改 UI，换一个 IP，查看 ID')
  assert.equal(merge('Check the A I model and open the U I panel'), 'Check the AI model and open the UI panel')
  assert.equal(merge('Fix my I P address'), 'Fix my IP address')
})

test('spaced-acronyms uses only the resolved catalogue and rejects node-local overrides', async () => {
  const registry = createMorphismRegistry([createSpacedAcronymsDefinition('default')])
  const catalogue = resolveDefaultAcronyms({ extraLayers: [{ source: 'workspace', entries: ['XYZ'], disabled: ['iOS'] }] })
  const schema = registry.get('spaced-acronyms')!.schema
  for (const key of ['extraAcronyms', 'disabledAcronyms']) {
    assert.deepEqual(validateConfig(schema, { [key]: ['iOS'] }), { ok: false, issues: [
      { path: key, code: 'unknown-field', params: { field: key } },
    ] })
  }
  const trace = await runPipeline(
    '打开 A P I、X Y Z 和 i O S 与 O S',
    {
      version: 1,
      nodes: [
        {
          id: 'acronyms',
          morphismId: 'spaced-acronyms',
          enabled: true,
          config: { catalogueRef: 'default', preselect: true },
        },
      ],
    },
    registry,
    {
      resolveRef: (kind, id) => kind === 'acronyms' && id === 'default' ? catalogue : undefined,
    },
  )
  assert.equal(trace.output, '打开 API、XYZ 和 i O S 与 OS')
})

test('overlap blocks whole acronyms without exposing substrings or suppressing adjacent occurrences', () => {
  const text = 'i O S，A P I，A P I，A P I。'
  const view: AcronymView = {
    ...defaultCatalogue,
    protectedRanges: () => [{ start: 0, end: 1 }, { start: 5, end: 6 }, { start: 11, end: 13 }, { start: 22, end: 23 }],
  }
  const { patches } = spacedAcronymsMorphism(text, {}, { resolveRef: () => view })
  assert.equal(applyPatches(text, patches), 'i O S，API，A P I，A P I。')
  const plain = spacedAcronymsMorphism(text, { preselect: false }, { resolveRef: () => defaultCatalogue })
  assert.deepEqual(plain.patches.map(p => p.to), ['iOS', 'API', 'API', 'API'])
  assert.equal(applyPatches(text, plain.patches), text)
})
