import assert from 'node:assert/strict'
import test from 'node:test'
import { resolveDefaultAcronyms } from '@miorin/cs-ai-acronyms'
import {
  CHINESE_NUMERALS_ID,
  SPACED_ACRONYMS_ID,
  buildReviewState,
  chineseNumeralsMorphism,
  createChineseNumeralsDefinition,
  createMorphismRegistry,
  createSpacedAcronymsDefinition,
  diffToPatches,
  matchChineseNumerals,
  normalizeChineseNumeral,
  renderReviewedText,
  runPipeline,
  setReviewItemStep,
  type MorphismDefinition,
} from '../dist/index.js'

const apply = (text: string, preselect = true) => {
  const patches = matchChineseNumerals(text, { preselect })
  let out = ''
  let cursor = 0
  for (const patch of patches) {
    out += text.slice(cursor, patch.start) + patch.to!
    cursor = patch.end
  }
  return out + text.slice(cursor)
}

test('converts exact compound integers, serial digit runs, decimals, versions, percentages, and per-milles', () => {
  const cases: readonly (readonly [string, string])[] = [
    ['第十二版', '第12版'],
    ['等待四十秒', '等待40秒'],
    ['五百一十二字节', '512字节'],
    ['四千零九十六', '4096'],
    ['九千五百', '9500'],
    ['预算是九万', '预算是90000'],
    ['一万两千', '12000'],
    ['十万零五百', '100500'],
    ['十万五千', '105000'],
    ['三亿五千万', '350000000'],
    ['二十两银子', '20两银子'],
    ['一百零二两', '102两'],
    ['二〇二六年十二月二十九日', '2026年12月29日'],
    ['一亿零五', '100000005'],
    ['四零六零', '4060'],
    ['端口五二三一九', '端口52319'],
    ['状态码四零四', '状态码404'],
    ['零三号窗口', '03号窗口'],
    ['八零后', '80后'],
    ['九零年代', '90年代'],
    ['二零年发布', '20年发布'],
    ['零点零五', '0.05'],
    ['三点一四', '3.14'],
    ['两点五倍', '2.5倍'],
    ['三点五万', '3.5万'],
    ['一点五亿', '1.5亿'],
    ['版本v零点四点一', '版本v0.4.1'],
    ['一点八点零', '1.8.0'],
    ['三点零五倍', '3.05倍'],
    ['百分之五', '5%'],
    ['百分之零点零五', '0.05%'],
    ['百分之一百', '100%'],
    ['千分之十', '10‰'],
    ['十二分钟', '12分钟'],
    ['去年三十岁', '去年30岁'],
    ['十一月上线', '11月上线'],
    ['二十大类', '20大类'],
    ['一万零五', '10005'],
    ['两百毫秒', '200毫秒'],
    ['一亿零五百万', '105000000'],
    ['十亿五千万', '1050000000'],
  ]
  for (const [input, expected] of cases) {
    assert.equal(apply(input), expected, input)
  }

  const patches = matchChineseNumerals('检查四零六零和百分之五。')
  assert.deepEqual(patches.map(p => ({ to: p.to, preselect: p.preselect, meta: p.meta })), [
    { to: '4060', preselect: true, meta: { source: CHINESE_NUMERALS_ID, ruleKey: '四零六零' } },
    { to: '5%', preselect: true, meta: { source: CHINESE_NUMERALS_ID, ruleKey: '百分之五' } },
  ])
})

test('rewrites common spoken aspect ratios as single reviewable edits', () => {
  const cases = [
    ['四比三啊、16比九啊', '4:3啊、16:9啊'],
    ['一比一还原，选四比三还是十六比九？', '1:1还原，选4:3还是16:9？'],
    ['对比四比三和九比十六，四比三比较合适', '对比4:3和9:16，4:3比较合适'],
    ['横屏十六比九，竖屏九比16', '横屏16:9，竖屏9:16'],
    ['裁成 3 比 4 或一比一', '裁成 3:4 或1:1'],
    ['三比二、二比三、四比五、五比四', '3:2、2:3、4:5、5:4'],
    ['二比一、一比二、16比10、十比十六', '2:1、1:2、16:10、10:16'],
    ['二十一比九和32比9', '21:9和32:9'],
  ]
  for (const [input, expected] of cases) {
    assert.equal(apply(input), expected, input)
    assert.deepEqual(matchChineseNumerals(expected), [])
  }
  assert.deepEqual(matchChineseNumerals('改成十六比九吧', { preselect: false }), [
    { start: 2, end: 6, to: '16:9', preselect: false, meta: { source: CHINESE_NUMERALS_ID, ruleKey: '十六比九' } },
  ])
  assert.equal(normalizeChineseNumeral('16比九'), '16:9')
  assert.equal(normalizeChineseNumeral('四比三大'), undefined)
  assert.equal(normalizeChineseNumeral('七比六'), undefined)
})

test('keeps comparisons, longer expressions and protected text out of aspect ratios', () => {
  for (const input of [
    '四比三大一', '3比4小', '方案四比三更好', '周四比三天前冷', '一比一个强', '七比六',
    '三四比三', '104比3', '四比30', '四比三比二', '四 比 三 比 二', '4比3.5', '4 比 3 还要大',
    'foo_4比3_bar', '用 `16比九` 和 https://example.com/四比三',
  ]) {
    assert.equal(apply(input), input, input)
  }
  assert.equal(apply('四比三点五小，百分之四比三高'), '四比3.5小，4%比三高')
})

test('preserves single chars, bare multipliers, idioms, approximations, colloquial shorthand, clock times, festivals, and protected spans', () => {
  const unchanged: readonly string[] = [
    '看一看',
    '三个文件',
    '重试两次',
    '等八秒',
    '周四开会',
    '十分重要',
    '十字路口',
    '十两银子',
    '千万别删',
    '万一失败',
    '百万富翁',
    '百分之百',
    '三三两两',
    '七上八下',
    '一五一十',
    '九九八十一',
    '不管三七二十一',
    '十有八九',
    '八九不离十',
    '乱七八糟',
    '七零八落',
    '十二分精神',
    '十二分感谢',
    '十二生肖',
    '二十四节气',
    '三十六计',
    '七十二变',
    '十万火急',
    '十万八千里',
    '退一万步说',
    '一万个放心',
    '九一八事变',
    '三四个',
    '二三十',
    '十四五',
    '二十三四',
    '一两百',
    '百八十',
    '二十几个',
    '二十来个',
    '一百来块',
    '一百二',
    '两千五',
    '三万五',
    '一亿五',
    '一万零两千',
    '二十零五',
    '两十',
    '下午三点零五分',
    '三点零五分',
    '两点零五',
    '上午十点零五',
    '双十一',
    '十一假期',
    '正月十五',
    '腊月二十三',
    '大年三十',
    '年三十',
    '初十五',
    '二十大',
    '二八年华',
    '五一劳动节',
    '一二',
    '三四',
    '壹仟贰佰元',
    '用 `四零六零` 作为代号',
    '```\n九千五百\n四零六零\n```',
    '打开 https://example.com/四零六零 查看',
    '查看 /tmp/九千五百 路径',
    'foo四零六零bar',
  ]
  for (const input of unchanged) {
    assert.equal(apply(input), input, input)
  }
})

test('normalizeChineseNumeral returns canonical values for unambiguous forms and undefined otherwise', () => {
  assert.equal(normalizeChineseNumeral('九万'), '90000')
  assert.equal(normalizeChineseNumeral('三亿五千万'), '350000000')
  assert.equal(normalizeChineseNumeral('三点五'), '3.5')
  assert.equal(normalizeChineseNumeral('百分之零点零五'), '0.05%')
  assert.equal(normalizeChineseNumeral('千分之十'), '10‰')
  assert.equal(normalizeChineseNumeral('0点05'), '0.05')
  assert.equal(normalizeChineseNumeral('3点5'), '3.5')
  assert.equal(normalizeChineseNumeral('3点五'), '3.5')
  assert.equal(normalizeChineseNumeral('三点5'), '3.5')
  assert.equal(normalizeChineseNumeral('1.8点0'), '1.8.0')
  assert.equal(normalizeChineseNumeral('1点8.0'), '1.8.0')
  assert.equal(normalizeChineseNumeral('百分之5'), '5%')
  assert.equal(normalizeChineseNumeral('百分之0.05'), '0.05%')
  assert.equal(normalizeChineseNumeral('百分之0点05'), '0.05%')
  assert.equal(normalizeChineseNumeral('百分之十二点5'), '12.5%')
  assert.equal(normalizeChineseNumeral('千分之10'), '10‰')
  assert.equal(normalizeChineseNumeral('千分之2.5'), '2.5‰')
  assert.equal(normalizeChineseNumeral('零三'), '03')
  assert.equal(normalizeChineseNumeral('两'), '2')
  assert.equal(normalizeChineseNumeral('十'), '10')
  assert.equal(normalizeChineseNumeral('二〇二六'), '2026')
  assert.equal(normalizeChineseNumeral('一百二'), undefined)
  assert.equal(normalizeChineseNumeral('三万五'), undefined)
  assert.equal(normalizeChineseNumeral('百分之百'), undefined)
  assert.equal(normalizeChineseNumeral('二十两'), undefined)
  assert.equal(normalizeChineseNumeral('一万零两千'), undefined)
  assert.equal(normalizeChineseNumeral('00点30'), undefined)
  assert.equal(normalizeChineseNumeral(''), undefined)
})

test('converts mixed arabic-chinese decimals, versions, and percentages while preserving ambiguous clock times', () => {
  const cases: readonly (readonly [string, string])[] = [
    ['0点05', '0.05'],
    ['3点5', '3.5'],
    ['2点5G', '2.5G'],
    ['Qwen3点5B', 'Qwen3.5B'],
    ['Qwen三点五B', 'Qwen3.5B'],
    ['TLS1点3', 'TLS1.3'],
    ['3点五', '3.5'],
    ['三点5', '3.5'],
    ['3点一四', '3.14'],
    ['100点25', '100.25'],
    ['2点75', '2.75'],
    ['3点1415', '3.1415'],
    ['1点25倍', '1.25倍'],
    ['1点25万', '1.25万'],
    ['3点15%', '3.15%'],
    ['1点44MB', '1.44MB'],
    ['v2点15', 'v2.15'],
    ['版本v2点15', '版本v2.15'],
    ['v0点4点1', 'v0.4.1'],
    ['1.8点0', '1.8.0'],
    ['1点8.0', '1.8.0'],
    ['192点168点1点1', '192.168.1.1'],
    ['百分之5', '5%'],
    ['百分之0.05', '0.05%'],
    ['百分之0点05', '0.05%'],
    ['百分之十二点5', '12.5%'],
    ['千分之10', '10‰'],
    ['千分之2.5', '2.5‰'],
  ]
  for (const [input, expected] of cases) {
    assert.equal(apply(input), expected, input)
  }

  const unchanged: readonly string[] = [
    '我们3点15开会',
    '改到10点30',
    '14点00集合',
    '下午3点15',
    '00点30',
    '下午3点5分',
    '3点5分',
    '凌晨0点05',
    '0点05分',
    '第3点',
    '有3点建议',
    'foo_3点5_bar',
    '用 `Qwen3点5B` 测试',
  ]
  for (const input of unchanged) {
    assert.equal(apply(input), input, input)
  }
  assert.deepEqual(matchChineseNumerals('3.14'), [])
})

test('respects glossary protectedRanges without requiring a glossary to run', () => {
  const text = '保留四零六零项目，改写九千五百条。'
  assert.equal(chineseNumeralsMorphism(text).patches.length, 2)
  const start = text.indexOf('四零六零')
  const result = chineseNumeralsMorphism(text, { catalogueRef: 'active' }, {
    resolveRef: (kind, id) => kind === 'acronyms' && id === 'active'
      ? { protectedRanges: () => [{ start, end: start + 4 }] }
      : undefined,
  })
  assert.deepEqual(result.patches.map(p => p.to), ['9500'])
})

test('composes in pipeline with spaced-acronyms and supports step-reversible review', async () => {
  const llmDef: MorphismDefinition<Record<string, unknown>> = {
    id: 'mock-llm',
    label: 'Mock LLM',
    role: 'rewrite',
    execution: 'model',
    schema: { fields: [] },
    defaultConfig: {},
    run: text => {
      const next = text.replace('API 4060个', 'API 4061项')
      return { patches: diffToPatches(text, next) }
    },
  }
  const registry = createMorphismRegistry([
    createSpacedAcronymsDefinition(),
    createChineseNumeralsDefinition(),
    llmDef,
  ])
  const input = '检查 A P I 四零六零个'
  const trace = await runPipeline(input, {
    version: 1,
    nodes: [
      { id: 'acronyms', morphismId: SPACED_ACRONYMS_ID, enabled: true, config: {} },
      { id: 'numerals', morphismId: CHINESE_NUMERALS_ID, enabled: true, config: {} },
      { id: 'llm', morphismId: 'mock-llm', enabled: true, config: {} },
    ],
  }, registry, {
    resolveRef: (kind, id) => kind === 'acronyms' && id === 'active'
      ? resolveDefaultAcronyms()
      : undefined,
  })

  assert.equal(trace.output, '检查 API 4061项')
  assert.equal(trace.steps[0].after, '检查 API 四零六零个')
  assert.equal(trace.steps[1].after, '检查 API 4060个')
  assert.equal(trace.steps[2].after, '检查 API 4061项')

  const review = buildReviewState(trace)
  assert.equal(renderReviewedText(review), '检查 API 4061项')
  const compound = review.edits.find(edit => edit.steps.length >= 3)
  assert.ok(compound)
  const backOne = setReviewItemStep(review, compound.id, 1)
  assert.equal(renderReviewedText(backOne), '检查 API 4060个')
  const backOriginal = setReviewItemStep(review, compound.id, 0)
  assert.equal(renderReviewedText(backOriginal), '检查 API 四零六零个')
})
