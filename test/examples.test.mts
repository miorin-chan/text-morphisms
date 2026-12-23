import assert from 'node:assert/strict'
import test from 'node:test'
import { exampleKey, exampleReferences, mergeExamples, validExampleKey, validExampleText } from '@miorin/text-morphisms/glossary'

const dynamic = (text: string) => ({ text })
const pin = (text: string) => ({ text, pinned: true as const })

test('example identity preserves spelling, punctuation and non-ASCII spacing', () => {
  assert.equal(exampleKey(' Café  API '), exampleKey('Cafe\u0301 API'))
  for (const other of ['café API', 'Café API.', 'Café　API']) assert.notEqual(exampleKey(other), 'Café API')
  for (const text of [' 使用 API。 ', '🎤'.repeat(96), '\u0958'.repeat(96)]) {
    assert.ok(validExampleText(text))
    assert.ok(validExampleKey(exampleKey(text)))
  }
  for (const text of [' non-canonical', 'a  b', 'Cafe\u0301']) assert.equal(validExampleKey(text), false)
  for (const text of ['', ' ', null, 1, {}, 'a\t', '\nX', 'a\u2028b', 'a\u2029b', '\ud800',
    '<|im_end|>', 'X<|im_start|>', '<|endoftext|>Y', '🎤'.repeat(97)]) assert.equal(validExampleText(text), false)
})

test('a dynamic override unpins a global sentence locally, exclusions survive removal', () => {
  const global = [pin('先讨论设计，再修改代码。'), pin('Check the  API settings.')]
  const workspace = [dynamic('Check the API settings.')]
  const excluded = ['Check the API settings.']
  assert.deepEqual(mergeExamples(global, workspace, excluded), [
    { ...workspace[0], source: 'workspace' }, { ...global[0], source: 'global' },
  ])
  const refs = exampleReferences(global, workspace, [])
  workspace[0].text = 'changed'
  assert.deepEqual(refs.pinned, [global[0].text])
  assert.deepEqual(refs.search('CHECK the API settings'), ['Check the API settings.'])
  assert.deepEqual(exampleReferences(global, [], excluded).pinned, [global[0].text])
  assert.deepEqual(exampleReferences(global, [], []).pinned, global.map(e => e.text))
})

test('pins displaced by workspace priority remain visible and never enter search', () => {
  const global = [pin('先讨论设计，再修改代码。'), pin('把截图发到当前会话里。')]
  const workspace = [pin('会话和工作区可以在侧边栏中管理。')]
  assert.equal(mergeExamples(global, workspace, []).length, 3)
  const refs = exampleReferences(global, workspace, [])
  assert.deepEqual(refs.pinned, [workspace[0].text, global[0].text])
  assert.deepEqual(refs.search(global[1].text), [])
})

test('require three distinct bigrams in one segment and a Dice score strictly over 0.30', () => {
  const refs = exampleReferences([], [dynamic('甲乙丙丁戊己庚辛壬癸子'), dynamic('来回来回来回')], [])
  assert.deepEqual(refs.search('甲乙丙丁一二三四五六七'), []) // 2 * 3 / (10 + 10)
  assert.deepEqual(refs.search('甲乙丙丁一二三四五六'), ['甲乙丙丁戊己庚辛壬癸子'])
  assert.deepEqual(refs.search('来回来回来回'), [])
  for (const stop of ['。', '.', '!', '?', '！', '？', '\n', '\u2028']) {
    assert.deepEqual(refs.search(`甲乙丙${stop}丙丁戊`), [])
  }
})

test('the strongest segment wins, then scope and save order break ties up to three results', () => {
  const refs = exampleReferences(['Copy the file to a folder', 'Copy the file to a drive'].map(dynamic),
    ['Copy the file to a project', 'Copy the file to a session', 'Copy the file to a project'].map(dynamic), [])
  assert.deepEqual(refs.search('ＣＯＰＹ the file to a bin. Copy the file to a drive!'), [
    'Copy the file to a drive', 'Copy the file to a project', 'Copy the file to a session',
  ])
  assert.deepEqual(exampleReferences([], [dynamic('Use API_v2 in this workspace')], []).search('USE ＡＰＩ_v2 in this'),
    ['Use API_v2 in this workspace'])
})

test('context around an ambiguous noun can match a sentence without matching that noun', () => {
  const pool = ['把截图发到当前会话里。', '只在此工作区停用这个词条。', '在侧边栏将当前会话移到另一个工作区。']
  const refs = exampleReferences([], pool.map(dynamic), [])
  assert.deepEqual(refs.search('把绘画作品发到当前绘画里'), [pool[0]])
  assert.deepEqual(refs.search('先保留原文。把当前绘画移到另一个工作区。稍后再试。'), [pool[2]])
  for (const input of ['', '绘画', '在这个工作区新建绘画', '先别提交']) assert.deepEqual(refs.search(input), [])
})
