import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  buildReviewState,
  chunkMorphism,
  countLexicalUnits,
  createMorphismRegistry,
  createSentenceChunksDefinition,
  createSpacedAcronymsDefinition,
  diffToPatches,
  renderReviewedText,
  runPipeline,
  segmentSentenceChunks,
  setReviewItemStep,
  trailingPunctuationLength,
  validateSpans,
  type MorphismDefinition,
  type PipelineSpec,
} from '../dist/core/index.js'

const sliceSpans = (text: string, config?: Parameters<typeof segmentSentenceChunks>[1]) =>
  segmentSentenceChunks(text, config).map(span => text.slice(span.start, span.end))

test('countLexicalUnits counts CJK chars and space-delimited words consistently across scripts', () => {
  assert.equal(countLexicalUnits(''), 0)
  assert.equal(countLexicalUnits('--- ... ，。！？'), 0)
  assert.equal(countLexicalUnits('今天天气'), 4)
  assert.equal(countLexicalUnits('Hello, world!'), 2)
  assert.equal(countLexicalUnits("don't stop API接口"), 5)
  assert.equal(countLexicalUnits('😀 𠀀 ok'), 2)
})

test('validateSpans accepts sorted disjoint non-empty spans and rejects invalid counterparts', () => {
  assert.deepEqual(validateSpans('abc def', [{ start: 0, end: 3 }, { start: 3, end: 7 }]), {
    ok: true,
    spans: [{ start: 0, end: 3 }, { start: 3, end: 7 }],
  })

  const empty = validateSpans('abc', [{ start: 1, end: 1 }])
  assert.equal(empty.ok, false)
  if (!empty.ok) assert.equal(empty.errors[0].code, 'invalid-range')

  const reversed = validateSpans('abc', [{ start: 2, end: 1 }])
  assert.equal(reversed.ok, false)
  if (!reversed.ok) assert.equal(reversed.errors[0].code, 'invalid-range')

  const oob = validateSpans('abc', [{ start: 0, end: 4 }])
  assert.equal(oob.ok, false)
  if (!oob.ok) assert.equal(oob.errors[0].code, 'out-of-bounds')

  const overlap = validateSpans('abcdef', [{ start: 0, end: 4 }, { start: 3, end: 6 }])
  assert.equal(overlap.ok, false)
  if (!overlap.ok) assert.equal(overlap.errors[0].code, 'unsorted-or-overlapping')

  const surrogate = validateSpans('😀 ok', [{ start: 0, end: 1 }])
  assert.equal(surrogate.ok, false)
  if (!surrogate.ok) assert.equal(surrogate.errors[0].code, 'surrogate-split')
})

test('segmentSentenceChunks merges tiny fragments backward and leading fillers forward', () => {
  const text = '今天先把接口文档发给前端。哦不对。先别发。我们先把单元测试补齐。'
  assert.deepEqual(sliceSpans(text), [
    '今天先把接口文档发给前端。哦不对。先别发。',
    '我们先把单元测试补齐。',
  ])

  const leading = '嗯。今天先把单元测试补齐，然后再提合并请求。'
  assert.deepEqual(sliceSpans(leading), [leading])
})

test('segmentSentenceChunks merges explicit Chinese and English self-repairs when enabled and avoids false positives', () => {
  const zh = '周三下午两点安排设计评审。哦不对，把设计评审改到周五下午三点。另外记得通知测试同学参加。'
  assert.deepEqual(sliceSpans(zh, { minUnits: 8, maxUnits: 48, mergeRepairs: true }), [
    '周三下午两点安排设计评审。哦不对，把设计评审改到周五下午三点。',
    '另外记得通知测试同学参加。',
  ])
  assert.deepEqual(sliceSpans(zh, { minUnits: 8, maxUnits: 48, mergeRepairs: false }), [
    '周三下午两点安排设计评审。',
    '哦不对，把设计评审改到周五下午三点。',
    '另外记得通知测试同学参加。',
  ])

  const en = 'Schedule the review for Wednesday afternoon. Wait, no, move the design review to Friday afternoon. Also invite the QA team.'
  assert.deepEqual(sliceSpans(en, { minUnits: 4, maxUnits: 48, mergeRepairs: true }), [
    'Schedule the review for Wednesday afternoon. Wait, no, move the design review to Friday afternoon.',
    'Also invite the QA team.',
  ])
  assert.deepEqual(sliceSpans(en, { minUnits: 4, maxUnits: 48, mergeRepairs: false }), [
    'Schedule the review for Wednesday afternoon.',
    'Wait, no, move the design review to Friday afternoon.',
    'Also invite the QA team.',
  ])

  const negatives = [
    '先检查当前分支。',
    '不要忘记带钥匙。',
    '不是所有人都同意。',
    '不对称的设计需要说明。',
    '算了一下总体延迟。',
    '等新盘到了再迁移。',
    'Wait for the new disk before migrating.',
    'No problem at all.',
  ].join(' ')
  assert.deepEqual(sliceSpans(negatives, { minUnits: 4, maxUnits: 48, mergeRepairs: true }), [
    '先检查当前分支。',
    '不要忘记带钥匙。',
    '不是所有人都同意。',
    '不对称的设计需要说明。',
    '算了一下总体延迟。',
    '等新盘到了再迁移。',
    'Wait for the new disk before migrating.',
    'No problem at all.',
  ])
})

test('segmentSentenceChunks keeps normal comma sentences intact and splits only overlong run-on sentences', () => {
  const normal = '如果明天下午有空，我们把接口文档过一遍。'
  assert.deepEqual(sliceSpans(normal), [normal])

  const overlong = '今天早上先整理接口文档，然后和前端确认字段名称，再检查错误码返回格式，接着补充单元测试用例，顺便核对日志输出内容，最后再提交合并请求。'
  const chunks = sliceSpans(overlong, { minUnits: 8, maxUnits: 24, mergeRepairs: true })
  assert.ok(chunks.length >= 3)
  assert.equal(chunks.join(''), overlong)
  for (const chunk of chunks) {
    assert.ok(countLexicalUnits(chunk) >= 8)
    assert.ok(countLexicalUnits(chunk) <= 24)
  }

  // Trailing short clause merges back into the previous sub-chunk.
  const trailingShort = '今天早上先整理接口文档，然后和前端确认字段名称，再检查错误码格式，好。'
  const trailingChunks = sliceSpans(trailingShort, { minUnits: 8, maxUnits: 24, mergeRepairs: true })
  assert.equal(trailingChunks.length, 2)
  assert.ok(trailingChunks[1].endsWith('好。'))
})

test('segmentSentenceChunks skips fenced code/rules and protects inline tokens, quotes, numbers, and line boundaries', () => {
  const text = [
    '先看 `a.b(); c.d()` 和 https://example.com/a.b?x=1。',
    '---',
    '```ts',
    'const x = "first. second.";',
    '```',
    'Dr. Smith checked e.g. v0.4.0 with 3.14, 1,000 items at 10:30.',
    '他说「先别发！等我确认。」然后再决定。',
    '这里有未闭合的（括号。另一句话在这里。',
  ].join('\n')

  assert.deepEqual(sliceSpans(text, { minUnits: 4, maxUnits: 48, mergeRepairs: true }), [
    '先看 `a.b(); c.d()` 和 https://example.com/a.b?x=1。',
    'Dr. Smith checked e.g. v0.4.0 with 3.14, 1,000 items at 10:30.',
    '他说「先别发！等我确认。」然后再决定。',
    '这里有未闭合的（括号。',
    '另一句话在这里。',
  ])

  assert.deepEqual(segmentSentenceChunks('---\n```md\nhello world.\n```'), [])
})

test('chunkMorphism and runPipeline lift patches, coalesce boundary insertions, preserve step rollback, and fail atomically', async () => {
  const input = '第一句。第二句。'
  const prefixEach = chunkMorphism(
    chunk => ({ patches: [{ start: 0, end: 0, to: '[' }, { start: chunk.length, end: chunk.length, to: ']' }] }),
    text => [
      { start: 0, end: 4 },
      { start: 4, end: text.length },
    ],
  )
  const wrapped = await prefixEach(input, {})
  assert.equal(wrapped.patches.length, 3)
  const registry0 = createMorphismRegistry([{
    id: 'wrap', label: 'Wrap', role: 'rewrite', execution: 'local-deterministic',
    schema: { fields: [] }, defaultConfig: {}, run: prefixEach,
  }])
  const wrappedTrace = await runPipeline(input, {
    version: 1,
    nodes: [{ id: 'w', morphismId: 'wrap', enabled: true, config: {} }],
  }, registry0)
  assert.equal(wrappedTrace.output, '[第一句。][第二句。]')

  const calls: string[] = []
  const downstreamSeen: string[] = []
  const mockLlm: MorphismDefinition = {
    id: 'mock-llm', label: 'Mock LLM', role: 'rewrite', execution: 'model',
    schema: { fields: [] }, defaultConfig: {},
    run(text) {
      calls.push(text)
      const next = text.replace('API 设置', '接口设置').replace('先别发', '先发')
      return { patches: diffToPatches(text, next) }
    },
  }
  const tagEnd: MorphismDefinition = {
    id: 'tag-end', label: 'Tag End', role: 'rewrite', execution: 'local-deterministic',
    schema: { fields: [] }, defaultConfig: {},
    run(text) {
      downstreamSeen.push(text)
      return { patches: [{ start: text.length, end: text.length, to: '✓' }] }
    },
  }
  const registry = createMorphismRegistry([
    createSpacedAcronymsDefinition('ws'),
    createSentenceChunksDefinition(),
    mockLlm,
    tagEnd,
  ])

  const doc = '打开 A P I 设置。哦不对。先别发。我们先把单元测试补齐。'
  const spec: PipelineSpec = {
    version: 1,
    nodes: [
      { id: 'acronyms', morphismId: 'spaced-acronyms', enabled: true, config: { catalogueRef: 'ws' } },
      { id: 'chunks', morphismId: 'sentence-chunks', enabled: true, config: { minUnits: 8, maxUnits: 48, mergeRepairs: true } },
      { id: 'llm', morphismId: 'mock-llm', enabled: true, config: {} },
      { id: 'tag', morphismId: 'tag-end', enabled: true, config: {} },
    ],
  }
  const trace = await runPipeline(doc, spec, registry, {
    resolveRef: () => ({ entries: [{ term: 'API', source: 'curated' }] }),
  })
  assert.equal(trace.aborted, false)
  assert.equal(trace.steps[1].status, 'unchanged')
  assert.equal(trace.steps[1].before, trace.steps[1].after)
  assert.equal(trace.steps[1].segments?.length, 2)
  assert.deepEqual(calls, ['打开 API 设置。哦不对。先别发。', '我们先把单元测试补齐。'])
  assert.deepEqual(downstreamSeen, ['打开 接口设置。哦不对。先发。', '我们先把单元测试补齐。'])
  assert.equal(trace.output, '打开 接口设置。哦不对。先发。✓我们先把单元测试补齐。✓')

  const review = buildReviewState(trace)
  const compound = review.edits.find(edit => edit.steps.length >= 3)
  assert.ok(compound)
  const midText = renderReviewedText(setReviewItemStep(review, compound.id, 1))
  assert.match(midText, /API 设置/)

  // Empty/code-only input yields zero spans and skips model calls entirely.
  calls.length = 0
  const codeOnlyTrace = await runPipeline('```\nconst a = 1;\n```', spec, registry)
  assert.equal(codeOnlyTrace.steps[1].segments?.length, 0)
  assert.equal(calls.length, 0)

  // Atomic failure on chunk 2 leaves passage unchanged; timeout budget is shared across chunks.
  let attempt = 0
  const flakyRegistry = createMorphismRegistry([
    createSentenceChunksDefinition(),
    {
      id: 'flaky', label: 'Flaky', role: 'rewrite', execution: 'model',
      schema: { fields: [] }, defaultConfig: {},
      async run() {
        attempt++
        if (attempt === 2) throw new Error('chunk 2 failed')
        return { patches: [{ start: 0, end: 0, to: '>' }] }
      },
    },
  ])
  const flakyTrace = await runPipeline('今天先把接口文档发给前端。我们先把单元测试补齐。', {
    version: 1,
    nodes: [
      { id: 'chunks', morphismId: 'sentence-chunks', enabled: true, config: {} },
      { id: 'flaky', morphismId: 'flaky', enabled: true, config: {}, onError: 'skip' },
    ],
  }, flakyRegistry)
  assert.equal(flakyTrace.steps[1].status, 'error')
  assert.equal(flakyTrace.output, '今天先把接口文档发给前端。我们先把单元测试补齐。')

  const slowRegistry = createMorphismRegistry([
    createSentenceChunksDefinition(),
    {
      id: 'slow', label: 'Slow', role: 'rewrite', execution: 'model',
      schema: { fields: [] }, defaultConfig: {},
      async run() {
        await new Promise(resolve => setTimeout(resolve, 40))
        return { patches: [] }
      },
    },
  ])
  const slowTrace = await runPipeline('今天先把接口文档发给前端。我们先把单元测试补齐。', {
    version: 1,
    nodes: [
      { id: 'chunks', morphismId: 'sentence-chunks', enabled: true, config: {} },
      { id: 'slow', morphismId: 'slow', enabled: true, config: {}, timeoutMs: 55 },
    ],
  }, slowRegistry)
  assert.equal(slowTrace.steps[1].status, 'timeout')
})

test('runPipeline reports invalid-spans when a segmenter emits malformed ranges', async () => {
  const registry = createMorphismRegistry([{
    id: 'bad-seg', label: 'Bad', role: 'segment', execution: 'local-deterministic',
    schema: { fields: [] }, defaultConfig: {},
    run: () => ({ spans: [{ start: 3, end: 1 }] }),
  }])
  const trace = await runPipeline('hello world', {
    version: 1,
    nodes: [{ id: 's', morphismId: 'bad-seg', enabled: true, config: {}, onError: 'abort' }],
  }, registry)
  assert.equal(trace.aborted, true)
  assert.equal(trace.steps[0].status, 'invalid-spans')
  assert.equal(trace.steps[0].spanErrors?.[0].code, 'invalid-range')
})

test('trailingPunctuationLength handles strip-period and strip-all while protecting ellipses, abbreviations, code, and quotes', () => {
  assert.equal(trailingPunctuationLength('今天先把接口整理一下。', 'keep'), 0)
  assert.equal(trailingPunctuationLength('今天先把接口整理一下。', 'strip-period'), 1)
  assert.equal(trailingPunctuationLength('Update the API.', 'strip-period'), 1)
  assert.equal(trailingPunctuationLength('这样行吗？', 'strip-period'), 0)
  assert.equal(trailingPunctuationLength('太好了！', 'strip-period'), 0)
  assert.equal(trailingPunctuationLength('这样行吗？', 'strip-all'), 1)
  assert.equal(trailingPunctuationLength('Wait?!', 'strip-all'), 2)
  assert.equal(trailingPunctuationLength('今天先把接口整理一下，', 'strip-all'), 1)

  for (const protectedText of ['Wait...', '等待……', 'etc.', 'e.g.', 'i.e.', 'U.S.', 'Ph.D.', 'Dr.', '3.14', 'v0.4.0', 'run `foo.`', '他说「先别发。」', '。']) {
    assert.equal(trailingPunctuationLength(protectedText, 'strip-period'), 0, `strip-period: ${protectedText}`)
    assert.equal(trailingPunctuationLength(protectedText, 'strip-all'), 0, `strip-all: ${protectedText}`)
  }
  assert.equal(trailingPunctuationLength('run `a.`.', 'strip-period'), 1)
  assert.equal(trailingPunctuationLength('3.14.', 'strip-period'), 1)
})

test('trailingPunctuation runs mechanically at line end across pure-local, chunked model, and chunkMorphism flows', async () => {
  const seen: string[] = []
  const appendPeriodLlm: MorphismDefinition = {
    id: 'append-llm', label: 'Append LLM', role: 'rewrite', execution: 'model',
    schema: { fields: [] }, defaultConfig: {},
    run(text) {
      seen.push(text)
      const cleaned = text.replace('然后，然后', '').replace('先别发', '先发')
      const after = cleaned.endsWith('。') || cleaned.endsWith('.') ? cleaned : `${cleaned}。`
      const patches = diffToPatches(text, after).map(p =>
        text.slice(p.start, p.end).includes('别')
          ? { ...p, meta: { advisories: [{ severity: 'warn' as const, code: 'neg', message: '否定词改动' }] } }
          : p,
      )
      return { patches }
    },
  }
  const registry = createMorphismRegistry([
    createSpacedAcronymsDefinition('ws'),
    createSentenceChunksDefinition(),
    appendPeriodLlm,
  ])
  const ctx = { resolveRef: () => ({ entries: [{ term: 'API', source: 'curated' }] }) }

  const makeSpec = (trailingPunctuation: 'keep' | 'strip-period' | 'strip-all', withLlm = true): PipelineSpec => ({
    version: 1,
    nodes: [
      { id: 'acronyms', morphismId: 'spaced-acronyms', enabled: true, config: { catalogueRef: 'ws' } },
      { id: 'chunks', morphismId: 'sentence-chunks', enabled: true, config: { minUnits: 8, maxUnits: 48, mergeRepairs: true, trailingPunctuation } },
      { id: 'llm', morphismId: 'append-llm', enabled: withLlm, config: {} },
    ],
  })

  // 1. Single-sentence input WITH period: period deletion attributed to sentence-chunks, advisory preserved on llm.
  const withPeriod = await runPipeline('然后，然后打开 A P I，先别发。', makeSpec('strip-period'), registry, ctx)
  assert.equal(withPeriod.output, '打开 API，先发')
  assert.equal(withPeriod.steps[1].status, 'applied')
  assert.deepEqual(withPeriod.steps[1].patches.map(p => [withPeriod.steps[1].before.slice(p.start, p.end), p.to]), [['。', '']])
  assert.ok(withPeriod.steps[2].patches.some(p => p.meta?.advisories?.some(a => a.code === 'neg')))
  assert.deepEqual(seen.splice(0), ['然后，然后打开 API，先别发'])

  // 2. Single-sentence input WITHOUT period: LLM's appended period is silently stripped; no +。 patch remains.
  const withoutPeriod = await runPipeline('然后，然后打开 A P I，先别发', makeSpec('strip-period'), registry, ctx)
  assert.equal(withoutPeriod.output, '打开 API，先发')
  assert.equal(withoutPeriod.steps[1].status, 'unchanged')
  assert.ok(!withoutPeriod.steps[2].patches.some(p => p.to?.includes('。')))
  assert.ok(withoutPeriod.steps[2].patches.some(p => p.meta?.advisories?.some(a => a.code === 'neg')))
  assert.deepEqual(seen.splice(0), ['然后，然后打开 API，先别发'])

  // 3. Clean input WITHOUT period: LLM only adding period collapses to unchanged ([]).
  const noopPeriod = await runPipeline('打开 A P I', makeSpec('strip-period'), registry, ctx)
  assert.equal(noopPeriod.output, '打开 API')
  assert.equal(noopPeriod.steps[2].status, 'unchanged')
  assert.deepEqual(noopPeriod.steps[2].patches, [])
  seen.length = 0

  // 4. Multi-sentence single line keeps internal separator and strips only line-final period.
  const twoSent = await runPipeline('今天先把接口整理一下。然后发给前端。', makeSpec('strip-period', false), registry, ctx)
  assert.equal(twoSent.output, '今天先把接口整理一下。然后发给前端')

  // 5. Multi-line prose strips trailing punctuation at the end of each line.
  const twoLines = await runPipeline('今天先把接口整理一下。\n明天再补充单元测试！', makeSpec('strip-all', false), registry, ctx)
  assert.equal(twoLines.output, '今天先把接口整理一下\n明天再补充单元测试')

  // 6. Advisories attached to an untouched pure annotation on a trimmed tail move onto the gap deletion.
  const advisoryTailRegistry = createMorphismRegistry([
    createSentenceChunksDefinition(),
    {
      id: 'tail-adv', label: 'Tail Adv', role: 'rewrite', execution: 'model',
      schema: { fields: [] }, defaultConfig: {},
      run(text) {
        return {
          patches: [
            { start: text.length, end: text.length, to: '。' },
            { start: text.length - 1, end: text.length, meta: { advisories: [{ severity: 'warn', code: 'tail', message: '末尾提醒' }] } },
          ],
        }
      },
    },
  ])
  const tailAdv = await runPipeline('打开 API。', {
    version: 1,
    nodes: [
      { id: 'c', morphismId: 'sentence-chunks', enabled: true, config: { trailingPunctuation: 'strip-period' } },
      { id: 't', morphismId: 'tail-adv', enabled: true, config: {} },
    ],
  }, advisoryTailRegistry)
  assert.equal(tailAdv.output, '打开 API')

  // 7. chunkMorphism honors trimEndLength equivalently outside runPipeline.
  const wrapped = chunkMorphism(
    chunk => ({ patches: [{ start: chunk.length, end: chunk.length, to: '。' }] }),
    text => segmentSentenceChunks(text, { trailingPunctuation: 'strip-period' }),
  )
  const wrappedRes = await wrapped('打开 API。', {})
  assert.deepEqual(wrappedRes.patches, [{ start: 6, end: 7, to: '', preselect: true }])
})
