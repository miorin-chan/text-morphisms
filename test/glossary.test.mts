import assert from 'node:assert/strict'
import test from 'node:test'
import { compileTerms, mergeTerms, personalReferences, termKey, vocabularyFor, mutedRule, termMatches,
  glossarySuggestionsMorphism, createGlossarySuggestionsDefinition,
  type Rule, type TermMatch } from '@miorin/text-morphisms/glossary'
import { applyPatches, createMorphismRegistry, createSpacedAcronymsDefinition, runPipeline,
  spacedAcronymsMorphism, type AcronymView } from '@miorin/text-morphisms/core'

const standard = (from: string) => ({ from, to: from })
const compile = (base: Rule[], global: Rule[] = [], workspace: Rule[] = []) => compileTerms(mergeTerms(base, global, workspace))
const pairs = (changes: TermMatch[]) => changes.map(({ from, to, preselect }) => [from, to, preselect])

test('keys fold ASCII case and horizontal whitespace without inventing or removing word breaks', () => {
  assert.equal(termKey('  VS\u3000\u00a0\t CoDe '), 'vs code')
  assert.notEqual(termKey('VSCode'), termKey('VS Code'))
  assert.equal(termKey('ÄÖß K ＡＢＣ ŒŒ 千问3'), 'ÄÖß K ＡＢＣ ŒŒ 千问3')
  assert.notEqual(termKey('Foo\nBar'), termKey('Foo Bar'))
})

test('workspace overrides global overrides base, including masks, without mutating inherited layers', () => {
  const base = [standard('GitHub'), standard('iOS'), standard('MLX'), standard('VS Code')]
  const global = [{ from: 'github', to: null }, { from: 'IOS', to: 'Ios' }, standard('绘画')]
  const workspace = [{ from: 'ios', to: 'IOS' }, { from: 'vs  code', to: null }, standard('Session')]
  assert.deepEqual(mergeTerms(base, global, workspace), [
    { from: 'github', to: null, source: 'global' }, { from: 'ios', to: 'IOS', source: 'workspace' },
    { ...standard('MLX'), source: 'base' }, { from: 'vs  code', to: null, source: 'workspace' },
    { ...standard('绘画'), source: 'global' }, { ...standard('Session'), source: 'workspace' },
  ])
  const index = compile(base, global, workspace)
  assert.ok(index.has(' GitHub '))
  assert.ok(index.has('VS\u3000Code'))
  assert.ok(index.has('绘画'))
  assert.equal(index.has('VSCode'), false)
  assert.deepEqual(index.scan('github vs code 绘画').matches, [])
  assert.deepEqual(pairs(index.scan('ios').matches), [['ios', 'IOS', true]])
  assert.deepEqual(pairs(compile(base, global).scan('ios github').matches), [['ios', 'Ios', true]])
  assert.deepEqual(pairs(compile(base).scan('ios github').matches), [['ios', 'iOS', true], ['github', 'GitHub', true]])
  const ambiguous = [standard('iOS'), standard('IOS')]
  assert.deepEqual(compile(base, ambiguous).scan('ios').matches, [])
  assert.deepEqual(pairs(compile(base, ambiguous, workspace).scan('ios').matches), [['ios', 'IOS', true]])
})

test('each occurrence points to the actual UTF-16 span and winning source in the original draft', () => {
  const index = compile([standard('GitHub')], [standard('MLX')], [{ from: '深度求索', to: 'DeepSeek' }])
  const draft = '🎤看github和GITHUB，用mlx处理深度求索。'
  assert.deepEqual(index.scan(draft).matches, [
    { start: 3, end: 9, from: 'github', to: 'GitHub', source: 'base', preselect: true },
    { start: 10, end: 16, from: 'GITHUB', to: 'GitHub', source: 'base', preselect: true },
    { start: 18, end: 21, from: 'mlx', to: 'MLX', source: 'global', preselect: true },
    { start: 23, end: 27, from: '深度求索', to: 'DeepSeek', source: 'workspace', preselect: false },
  ])
  for (const change of index.scan(draft).matches) assert.equal(draft.slice(change.start, change.end), change.from)
  assert.deepEqual(index.scan('github深度求索mlx').matches.map(change => change.from), ['github', '深度求索', 'mlx'])
  assert.deepEqual(index.scan('GitHub 和 MLX').matches, [])
})

test('only a case change is preselected and every space in a standard spelling stays in place', () => {
  const index = compile([standard('VS Code'), standard('DeepSeek Harness'),
    { from: 'VSCode', to: 'VS Code' }, { from: 'Deep Seek Harness', to: 'DeepSeek Harness' }])
  assert.deepEqual(pairs(index.scan('vs  code、DeepSeek\u3000\u00a0harness、VSCode、deep   SEEK harness').matches), [
    ['vs  code', 'VS  Code', true], ['DeepSeek\u3000\u00a0harness', 'DeepSeek\u3000\u00a0Harness', true],
    ['VSCode', 'VS Code', false], ['deep   SEEK harness', 'DeepSeek Harness', false],
  ])
  assert.deepEqual(index.scan('VS\tCode 与 DeepSeek  Harness 和 DeepSeekHarness').matches, [])
  assert.deepEqual(compile([standard('DeepSeek')]).scan('Deep Seek').matches, [])
})

test('longest phrase wins, including correct or masked phrases that protect shorter matches', () => {
  const index = compile([
    { from: 'Deep Seek', to: 'DeepSeek' }, { from: 'Deep Seek Harness', to: 'DSH' },
    { from: 'Seek Harness', to: 'SH' }, { from: 'Harness', to: 'Tool' },
    standard('DeepSeek Harness'), { from: 'Other Harness', to: null },
  ])
  assert.deepEqual(pairs(index.scan('Deep Seek Harness 和 Deep Seek，接着 Harness。').matches), [
    ['Deep Seek Harness', 'DSH', false], ['Deep Seek', 'DeepSeek', false], ['Harness', 'Tool', false],
  ])
  assert.deepEqual(index.scan('DeepSeek Harness 和 Other Harness').matches, [])
  assert.deepEqual(pairs(index.scan('deepseek harness').matches), [['deepseek harness', 'DeepSeek Harness', true]])
})

test('a canonical alias target protects inner words unless the whole input has an explicit definition', () => {
  const rules = [{ from: 'DSH', to: 'DeepSeek Harness' }, { from: 'Harness', to: 'Tool' }]
  const index = compile(rules)
  assert.equal(index.has('DeepSeek Harness'), false)
  assert.deepEqual(index.scan('DeepSeek Harness').matches, [])
  const rename = { from: 'DeepSeek Harness', to: 'New App' }
  for (const ordered of [[...rules, rename], [rename, ...rules]]) {
    assert.deepEqual(pairs(compile(ordered).scan('DSH 和 DeepSeek Harness').matches), [
      ['DSH', 'DeepSeek Harness', false], ['DeepSeek Harness', 'New App', false],
    ])
  }
})

test('references first match the complete text with base, muted, canonical and cyclic spans intact', () => {
  const rules = mergeTerms([standard('Deep Learning'), standard('IP地址')], [
    standard('Deep'), { from: 'dsh', to: 'Deep System' }, { from: '绘画', to: '会话' },
    { from: 'IP地址', to: 'IP地址' }, { from: 'Deep Think', to: 'Loop' },
  ], [
    { from: 'Deep Seek', to: null }, { from: 'Loop', to: 'Deep Think' }, standard('Atlas'),
  ])
  const refs = personalReferences(compileTerms(rules), [])
  assert.deepEqual(refs.match('deep learning，deep seek、deep think，deep system，Atlas，/deep，`deep`，deep.foo'), [])
  assert.deepEqual(refs.match('deep deep DEEP，绘画作品发到当前绘画，atlas ATLAS，ip 地址和ip地址'), [
    { from: 'deep', to: 'Deep', source: 'global' }, { from: '绘画', to: '会话', source: 'global' },
    { from: 'atlas', to: 'Atlas', source: 'workspace' }, { from: 'ip 地址', to: 'IP 地址', source: 'global' },
  ])
  assert.deepEqual(refs.match('dsh'), [{ from: 'dsh', to: 'Deep System', source: 'global' }])
  assert.deepEqual(refs.match('绘画'), [{ from: '绘画', to: '会话', source: 'global' }])
})

test('a surviving alias cannot resurrect a muted, overridden or cyclic spelling as vocabulary', () => {
  const global = [standard('iOS'), { from: '苹果系统', to: 'iOS' }, { from: '甲', to: '乙' }]
  const pick = (workspace: Rule[], selected: string[] = []) => vocabularyFor(mergeTerms([], global, workspace), ['iOS', '乙'], selected, [], 8)
  assert.deepEqual(pick([{ from: 'ios', to: null }, { from: '乙', to: '甲' }], ['甲']), [])
  assert.deepEqual(pick([{ from: 'ios', to: 'IOS' }, standard('甲')]), [])
  assert.deepEqual(pick([{ from: '系统', to: 'IOS' }, standard('甲')], ['IOS']), [{ text: 'IOS', source: 'workspace' }])
  assert.deepEqual(pick([{ from: '苹果系统', to: 'iOS' }, standard('甲')], ['iOS']), [{ text: 'iOS', source: 'workspace' }])
  assert.deepEqual(pick([]), [{ text: 'iOS', source: 'global' }, { text: '乙', source: 'global' }])
})

test('no inference from Chinese pronunciation and no recursive rewrites or cross-layer cycles', () => {
  assert.deepEqual(compile([standard('会话')]).scan('把当前绘画移到侧边栏').matches, [])
  const global = [{ from: '绘画', to: '会话' }, { from: '会话', to: '对话' }]
  assert.deepEqual(pairs(compile([], global).scan('绘画和会话').matches), [['绘画', '会话', false], ['会话', '对话', false]])
  const cycle = compile([], global, [{ from: '对话', to: '绘画' }])
  assert.deepEqual(cycle.scan('绘画和会话和对话').matches, [])
  assert.ok(cycle.has('绘画'))
  assert.deepEqual(compile([], global, [standard('绘画')]).scan('保留绘画').matches, [])
})

test('complete technical spellings support punctuation and digits while ignoring similar substrings', () => {
  const index = compile([...['C++', 'C#', '.NET', 'Node.js', 'Qwen3-ASR', '1Password', 'Wi-Fi', 'Socket.IO'].map(standard),
    { from: 'notepad ++', to: 'Notepad++' }, { from: 'nextjs', to: 'Next.js' }])
  assert.deepEqual(pairs(index.scan('c++，c#、.net 和 node.js。qwen3-asr 1password wi-fi socket.io notepad ++ nextjs.').matches), [
    ['c++', 'C++', true], ['c#', 'C#', true], ['.net', '.NET', true], ['node.js', 'Node.js', true],
    ['qwen3-asr', 'Qwen3-ASR', true], ['1password', '1Password', true], ['wi-fi', 'Wi-Fi', true],
    ['socket.io', 'Socket.IO', true], ['notepad ++', 'Notepad++', false], ['nextjs', 'Next.js', false],
  ])
  assert.deepEqual(index.scan('c+++ c#x site.net node.js.org wi-fi-client x1password socket.io/foo').matches, [])
})

test('skip identifiers, code, URL, email, package, path and symbol fragments but retain ordinary punctuation', () => {
  const index = compile(['GitHub', 'MLX', 'HTTP', 'HTTPS', 'Rust'].map(standard))
  for (const draft of [
    'githubActions', 'mygithub', '2github', 'github2', 'mlx_core', 'égithub', 'githubé', 'github\u0301',
    'org-github', 'github-cli', 'github.com', 'www.github.io', 'github:token', 'org:github', 'github@v2',
    'https://github.com/org/中文github?q=github', 'http://github', 'me@github.com', '@org/github', '@github',
    './github', 'C:\\tools\\github', '文件/测试github', '@org/我的github', 'github/file', 'github.js', 'github#1',
    'github+x', '$github', 'github++',
    'github()', 'call(github)', 'obj.github', 'github[1]', 'github?.id', 'github::rust', 'github=value',
    '`github`', '`use github for rust`', '```let github = rust```', 'const github = rust', 'github + rust',
    'github’s', "github's", 'const s = "github"', "import 'rust'",
  ]) assert.deepEqual(index.scan(draft).matches, [], draft)
  assert.deepEqual(index.scan('看github，mlx好。Use (github) or rust.').matches.map(change => change.from), ['github', 'mlx', 'github', 'rust'])
  assert.deepEqual(
    index.scan('《github》「mlx」“rust”‘http’【https】\ufffcgithub').matches.map(change => change.from),
    ['github', 'mlx', 'rust', 'http', 'https', 'github'],
  )
})

test('paired CJK quotes, book-title marks, and chip atoms preserve delimiters around dictated terms', () => {
  const index = compile([], [
    { from: '武艺全书', to: '5e全书' },
    { from: '五亿全书', to: '5e全书' },
  ])
  const draft = '我在看《武艺全书》和《五亿全书》，还有〈武艺全书〉、“五亿全书”、「武艺全书」、『五亿全书』、【武艺全书】、‘五亿全书’、\ufffc武艺全书，跳过《/tmp/武艺全书》。'
  const matches = index.scan(draft).matches
  assert.deepEqual(matches.map(change => change.from), [
    '武艺全书', '五亿全书', '武艺全书', '五亿全书', '武艺全书', '五亿全书', '武艺全书', '五亿全书', '武艺全书',
  ])
  assert.ok(matches.every(change => change.to === '5e全书'))
  const applied = applyPatches(draft, matches.map(({ start, end, to }) => ({ start, end, to })))
  assert.equal(
    applied,
    '我在看《5e全书》和《5e全书》，还有〈5e全书〉、“5e全书”、「5e全书」、『5e全书』、【5e全书】、‘5e全书’、\ufffc5e全书，跳过《/tmp/武艺全书》。',
  )
})

test('a compiled index supports thousands of public entries and is independent of later edits', () => {
  const rules = Array.from({ length: 6000 }, (_, i) => ({ ...standard('Tool' + i), source: 'base' as const }))
  const index = compileTerms(rules)
  rules[5999].to = 'Changed'
  rules.length = 0
  assert.deepEqual(pairs(index.scan('tool5999 tool0 tool6000').matches), [['tool5999', 'Tool5999', true], ['tool0', 'Tool0', true]])
  assert.ok(index.has('TOOL5999'))
  assert.equal(index.has('TOOL6000'), false)
})

test('muting and search preserve the canonical spelling and the original mixed-script key', () => {
  const muted = mutedRule([standard('IP地址')], 'ip地址')
  assert.deepEqual(muted, { from: 'IP地址', to: null, previous: 'IP地址' })
  assert.deepEqual(mutedRule([muted], 'IP地址'), muted)
  assert.equal(termMatches(muted, 'ip 地址'), true)
  const index = compile([standard('IP地址')], [], [{ from: '绘画', to: '会话' }])
  const text = 'ip 地址和绘画'
  const ctx = { resolveRef: () => index.scan(text) }
  const result = glossarySuggestionsMorphism(text, {}, ctx)
  assert.deepEqual(result.patches, [
    { start: 0, end: 5, to: 'IP 地址', preselect: true, meta: { source: 'base', ruleKey: 'ip地址' } },
    { start: 6, end: 8, to: '会话', preselect: false, meta: { source: 'workspace', ruleKey: '绘画' } },
  ])
  assert.equal(applyPatches(text, result.patches), 'IP 地址和绘画')
  assert.throws(() => glossarySuggestionsMorphism('前文' + text, {}, ctx), /current input/)
  assert.deepEqual(glossarySuggestionsMorphism(text, {}).patches, [])
})

test('workspace vocabulary takes priority within a caller-supplied budget and shares the index cycle set', () => {
  const rules = mergeTerms([], [standard('MLX'), { from: '绘画', to: '会话' }], [standard('DSH'), { from: '会话', to: '绘画' }])
  const index = compileTerms(rules)
  assert.deepEqual(index.cycles, new Set(['绘画', '会话']))
  const pick = (limit: number) => vocabularyFor(rules, ['MLX', '会话'], ['绘画', 'DSH'], [], limit, index.cycles)
  assert.deepEqual(pick(0), [])
  assert.deepEqual(pick(1), [{ text: 'DSH', source: 'workspace' }])
  const selected = pick(2)
  const refs = personalReferences(index, selected)
  selected[0].text = 'Changed'
  assert.deepEqual(refs.vocabulary, [{ text: 'DSH', source: 'workspace' }, { text: 'MLX', source: 'global' }])
})

test('correct, muted, cyclic and canonical spellings reserve spans even without visible suggestions', () => {
  const index = compile([], [standard('A P I'), { from: 'I O S', to: null }, { from: 'D S H', to: 'Loop' }],
    [{ from: 'Loop', to: 'D S H' }, { from: 'Service', to: 'U I' }])
  const text = '🎤A P I、I O S、D S H、U I'
  const scan = index.scan(text)
  assert.deepEqual(scan.matches, [])
  assert.deepEqual(scan.ranges.map(({ start, end }) => text.slice(start, end)), ['A P I', 'I O S', 'D S H', 'U I'])
  const view: AcronymView = {
    entries: ['API', 'iOS', 'DSH', 'UI'].map(term => ({ term, source: 'public' })),
    protectedRanges: () => scan.ranges,
  }
  assert.deepEqual(spacedAcronymsMorphism(text, {}, { resolveRef: () => view }).patches, [])
})

test('one scan supplies synchronous suggestions and acronym protection on the same draft', async () => {
  const text = '打开 A P I 设置，查看 A P I。'
  const index = compile([], [], [{ from: 'A P I 设置', to: '接口设置' }])
  const scan = index.scan(text)
  const view: AcronymView = {
    entries: [{ term: 'API', source: 'curated' }],
    protectedRanges: () => scan.ranges,
  }
  const ctx = { resolveRef(kind: string, id: string) {
    assert.equal(id, 'active')
    return kind === 'glossary' ? scan : kind === 'acronyms' ? view : undefined
  } }
  const terms = glossarySuggestionsMorphism(text, {}, ctx)
  const merged = spacedAcronymsMorphism(text, {}, ctx)
  assert.deepEqual(terms.patches.map(p => [p.start, p.end, p.to]), [[3, 11, '接口设置']])
  assert.deepEqual(merged.patches.map(p => [p.start, p.end, p.to]), [[15, 20, 'API']])
  const registry = createMorphismRegistry([createGlossarySuggestionsDefinition(), createSpacedAcronymsDefinition()])
  const nodes = ['glossary-suggestions', 'spaced-acronyms'].map(id => ({ id, morphismId: id, enabled: true, config: {} }))
  const trace = await runPipeline(text, { version: 1, nodes }, registry, ctx)
  assert.deepEqual(trace.steps.map(step => step.patches), [terms.patches, merged.patches])
  assert.equal(trace.output, '打开 A P I 设置，查看 API。')
})

test('acronym protection follows the actual input after earlier length-changing edits', async () => {
  const text = '打开 A P I 设置，查看 A P I。'
  const prefix = '请先在此项目中'
  const index = compile([], [], [{ from: 'A P I 设置', to: '接口设置' }])
  const view: AcronymView = {
    entries: [{ term: 'API', source: 'curated' }],
    protectedRanges(input) {
      assert.equal(input, prefix + text)
      return index.scan(input).ranges
    },
  }
  const registry = createMorphismRegistry([{
    id: 'prefix', label: 'Prefix', role: 'rewrite', execution: 'model', schema: { fields: [] }, defaultConfig: {},
    run: () => ({ patches: [{ start: 0, end: 0, to: prefix }] }),
  }, createSpacedAcronymsDefinition()])
  const nodes = ['prefix', 'spaced-acronyms'].map(id => ({ id, morphismId: id, enabled: true, config: {} }))
  const trace = await runPipeline(text, { version: 1, nodes }, registry, { resolveRef: () => view })
  assert.equal(trace.output, prefix + '打开 A P I 设置，查看 API。')
})
