import type { AcronymView } from './core/spaced-acronyms.js'
import type { MorphismContext, MorphismDefinition, MorphismResult } from './core/types.js'
import type { ExampleReferences } from './examples.js'

export * from './examples.js'

export interface GlossaryRequest {
  sessionId: string
  workspaceId?: string
  acronyms: boolean
  references: boolean
  examples?: boolean
}

export interface GlossaryViews {
  readonly acronyms?: AcronymView
  readonly references?: PersonalReferences
  readonly examples?: ExampleReferences
}

export interface Rule {
  from: string
  to: string | null
  /** A local preference that can be restored after muting it. */
  previous?: string
}

export type TermSource = 'base' | 'global' | 'workspace'
type PersonalSource = Exclude<TermSource, 'base'>

export interface VocabularyItem {
  text: string
  source: PersonalSource
}

export interface PersonalReferences {
  match(text: string): readonly { from: string, to: string, source: PersonalSource }[]
  readonly vocabulary: readonly VocabularyItem[]
}

export interface EffectiveRule extends Rule {
  source: TermSource
  mixed?: boolean
}

export interface TermMatch {
  start: number
  end: number
  from: string
  to: string
  source: TermSource
  preselect: boolean
  /** Original normalized key for an inferred spelling, such as `ip地址` for `ip 地址`. */
  muteKey?: string
}

export interface TermScan {
  matches: TermMatch[]
  /** All occupied spans, including correct spellings, aliases, masks and cycles. */
  ranges: { start: number, end: number }[]
}

export interface CompiledTerms {
  readonly cycles: ReadonlySet<string>
  scan(text: string): TermScan
  has(from: string): boolean
}

const spaces = /[\p{Zs}\t]+/gu
const foldCase = (text: string) => text.replace(/[A-Z]/g, letter => letter.toLowerCase())

export function termKey(from: string) {
  return foldCase(from.trim().replace(spaces, ' '))
}

export function mutedRule(rules: readonly Rule[], from: string): Rule {
  const key = termKey(from)
  const local = rules.find(rule => termKey(rule.from) === key)
  const previous = local?.to ?? local?.previous
  return { from: local?.from ?? from, to: null, ...(previous && { previous }) }
}

const mixedWord = /^([a-z0-9]+)(\p{Script=Han}+)$/u
const spacedWord = (key: string) => key.replace(mixedWord, '$1 $2')

// Search also accepts the spaced spelling as it appears in a draft.
export function termMatches(rule: Rule | null | undefined, needle: string) {
  return [rule?.from, rule?.to, rule?.previous].some(value => {
    if (!value) return false
    const key = termKey(value)
    return key.includes(needle) || spacedWord(key).includes(needle)
  })
}

// Only aliases between distinct keys form edges. A case preference is a terminal,
// and a long but acyclic chain still means one substitution per original span.
export function cycleKeys(rules: Iterable<Rule>) {
  const edges = new Map<string, string>()
  for (const { from, to } of rules) {
    if (to === null || from === to) continue
    const key = termKey(from), target = termKey(to)
    if (key !== target) edges.set(key, target)
  }
  const cycles = new Set<string>()
  for (let key of edges.keys()) {
    const path = new Set<string>()
    while (!path.has(key)) {
      const next = edges.get(key)
      if (next === undefined) break
      path.add(key)
      key = next
    }
    let cyclic = false
    for (const step of path) {
      if (step === key) cyclic = true
      if (cyclic) cycles.add(step)
      edges.delete(step)
    }
  }
  return cycles
}

// A spelling needs a surviving personal definition in its own layer. An
// explicit rule for its name can also protect, mute or change that spelling.
export function vocabularyFor(rules: readonly EffectiveRule[], global: readonly string[],
  workspace: readonly string[], excluded: readonly string[], limit: number,
  cycles: ReadonlySet<string> = cycleKeys(rules)): VocabularyItem[] {
  if (limit <= 0 || (!global.length && !workspace.length)) return []
  const targets = { global: new Set<string>(), workspace: new Set<string>() }
  const definitions = new Map<string, EffectiveRule>()
  const blocked = new Set(excluded.map(termKey))
  for (const rule of rules) {
    if (rule.source === 'base') continue
    const key = termKey(rule.from)
    definitions.set(key, rule)
    if (rule.to === null || cycles.has(key)) continue
    targets[rule.source].add(rule.to)
    if (rule.source === 'workspace') {
      const spelling = termKey(rule.to)
      if (global.some(text => termKey(text) === spelling && text !== rule.to)) blocked.add(spelling)
    }
  }
  const items: VocabularyItem[] = []
  for (const source of ['workspace', 'global'] as const) {
    for (const text of source === 'workspace' ? workspace : global) {
      const key = termKey(text), rule = definitions.get(key)
      if (!targets[source].has(text) || cycles.has(key)) continue
      if (rule && (rule.source === 'workspace' || source === 'global') && rule.to !== text) continue
      if (source === 'global' && blocked.has(key)) continue
      items.push({ text, source })
      if (items.length >= limit) return items
      blocked.add(key)
    }
  }
  return items
}

export function mergeTerms(base: readonly Rule[], global: readonly Rule[], workspace: readonly Rule[]): EffectiveRule[] {
  const effective = new Map<string, EffectiveRule>()
  const layers = { base, global, workspace }
  for (const source of ['base', 'global', 'workspace'] as const) {
    for (const { from, to } of layers[source]) {
      const key = termKey(from)
      const old = effective.get(key)
      // Conflicting definitions at the same priority reserve the spelling.
      const conflict = old?.source === source && old.to !== to
      // The two spacings belong to one catalogue row, even after a user
      // overrides or disables it. Explicit spaced entries are independent.
      const mixed = old?.mixed || (source === 'base' && mixedWord.test(key))
      effective.set(key, { from, to: conflict ? null : to, source, ...(mixed && { mixed }) })
    }
  }
  return [...effective.values()]
}

// Non-Han identifiers are indivisible. Han names can occur inside continuous
// speech. Offsets come from matchAll on a length-preserving ASCII case fold.
const token = /`[^`]*`|[/\\@][^\s\ufffc，。！？；：、（）《》〈〉「」『』“”‘’【】〔〕〖〗［］｛｝]*|[\p{Zs}\t]+|\+\+|(?:(?!\p{Script=Han})[\p{L}\p{M}\p{N}_])+|./gsu
const separate = /^[\p{Script=Han}\p{Extended_Pictographic}\s\ufffc，。！？；：、（）《》〈〉「」『』“”【】〔〕〖〗［］｛｝…—～·,;]$/u

interface Token { key: string, start: number }

function boundary(tokens: Token[], index: number, direction: -1 | 1) {
  const adjacent = tokens[index + direction]?.key
  const beyond = tokens[index + 2 * direction]?.key
  // Spaces around an assignment or operator don't make its operands prose.
  if (adjacent === ' ' && beyond && /^[=+<>|&{}]$/u.test(beyond)) return false
  if (!adjacent || separate.test(adjacent)) return true
  if (/\p{Script=Han}/u.test(tokens[index].key) && /^[\p{L}\p{N}]+$/u.test(adjacent)) return true
  // A sentence stop or outer quote/parenthesis is fine; an extension, URL query, contraction or call isn't.
  if (direction > 0 ? !/^[.!?:)’]$/u.test(adjacent) : !/^[(‘]$/u.test(adjacent)) return false
  return !beyond || separate.test(beyond)
}

function keepSpacing(from: string, to: string) {
  const gaps = from.match(spaces)
  let i = 0
  return to.replace(spaces, gap => gaps?.[i++] ?? gap)
}

interface Terminal {
  muteKey?: string
  to: string | null
  source: TermSource
  caseOnly: boolean
  technical: boolean
}

interface Trie {
  children: Map<string, Trie>
  rule?: Terminal
}

export function compileTerms(effective: readonly EffectiveRule[]): CompiledTerms {
  const keys = new Set(effective.map(rule => termKey(rule.from)))
  const root: Trie = { children: new Map() }
  const hasPersonal = effective.some(rule => rule.source !== 'base')
  function terminal(key: string) {
    let node = root
    for (const part of key.match(token) ?? []) {
      let child = node.children.get(part)
      if (!child) {
        child = { children: new Map() }
        node.children.set(part, child)
      }
      node = child
    }
    return node
  }

  // Independently valid layers can introduce a cycle when merged. Keep its
  // members as protected spans, just like explicit masks and canonical names.
  const cycles = cycleKeys(effective)
  for (const { from, to, source, mixed } of effective) {
    const key = termKey(from), target = to === null ? null : termKey(to)
    const technical = source === 'base' && /\p{Script=Han}/u.test(key)
    const rule = { to: cycles.has(key) ? null : to, source, caseOnly: key === target, technical }
    terminal(key).rule = rule
    if (mixed && !keys.has(spacedWord(key))) {
      const spaced = rule.caseOnly && rule.to ? rule.to.replace(/^([a-zA-Z0-9]+)/u, '$1 ') : rule.to
      terminal(spacedWord(key)).rule = { ...rule, to: spaced, muteKey: key }
    }
    // A target phrase protects its component words but never invents an input
    // definition. Explicit rules for that phrase always take precedence.
    if (target && !keys.has(target)) terminal(target).rule = { to: null, source, technical, caseOnly: false }
  }

  function longest(tokens: Token[], i: number, personalOnly = false) {
    if (!root.children.has(tokens[i].key) || !boundary(tokens, i, -1)) return
    let node: Trie | undefined = root
    let best: { rule: Terminal, last: number } | undefined
    for (let j = i; j < tokens.length; j++) {
      node = node.children.get(tokens[j].key)
      if (!node) break
      const rule = node.rule
      if (rule && (!personalOnly || rule.source !== 'base') && boundary(tokens, j, 1)) best = { rule, last: j }
    }
    return best
  }

  function scan(text: string): TermScan {
    const tokens = Array.from(foldCase(text).matchAll(token), part => ({
      key: /^[\p{Zs}\t]/u.test(part[0]) ? ' ' : part[0], start: part.index,
    }))
    const matches: TermMatch[] = []
    const ranges: TermScan['ranges'] = []
    for (let i = 0; i < tokens.length; i++) {
      const best = longest(tokens, i)
      if (!best) continue
      let { rule, last } = best
      // Han text has no word separators. For example, the public spelling
      // 单元测试 must not swallow a user's 测试用例 in 单元测试用例.
      if (rule.technical && hasPersonal) {
        for (let j = i; j <= last; j++) {
          const personal = longest(tokens, j, true)
          if (personal) {
            i = j
            rule = personal.rule
            last = personal.last
            break
          }
        }
      }
      const start = tokens[i].start, end = tokens[last + 1]?.start ?? text.length
      i = last
      ranges.push({ start, end })
      if (rule.to === null) continue
      const from = text.slice(start, end)
      const to = rule.caseOnly ? keepSpacing(from, rule.to) : rule.to
      if (from !== to) matches.push({
        start, end, from, to, source: rule.source, preselect: rule.caseOnly,
        ...(rule.muteKey && { muteKey: rule.muteKey }),
      })
    }
    return { matches, ranges }
  }

  return { scan, cycles, has: from => keys.has(termKey(from)) }
}

export function personalReferences(index: CompiledTerms, vocabulary: readonly VocabularyItem[]): PersonalReferences {
  return Object.freeze({
    vocabulary: Object.freeze(vocabulary.map(item => Object.freeze({ ...item }))),
    match(text: string) {
      const seen = new Set<string>()
      return index.scan(text).matches.flatMap(({ from, to, source, muteKey }) => {
        if (source === 'base') return []
        const key = muteKey ?? termKey(from)
        if (seen.has(key)) return []
        seen.add(key)
        return [{ from, to, source }]
      })
    },
  })
}

export const GLOSSARY_SUGGESTIONS_ID = 'glossary-suggestions'

export function glossarySuggestionsMorphism(
  text: string, _config: Record<string, never>, ctx?: MorphismContext,
): MorphismResult {
  const scan = ctx?.resolveRef?.('glossary', 'active') as TermScan | undefined
  if (!scan) return { patches: [] }
  const patches = scan.matches.map(({ start, end, from, to, source, preselect, muteKey }) => {
    if (text.slice(start, end) !== from) throw new Error('Glossary scan does not match the current input')
    return { start, end, to, preselect, meta: { source, ruleKey: muteKey ?? termKey(from) } }
  })
  return { patches }
}

export function createGlossarySuggestionsDefinition(): MorphismDefinition<Record<string, never>> {
  return {
    id: GLOSSARY_SUGGESTIONS_ID,
    label: 'Glossary suggestions',
    role: 'rewrite',
    execution: 'local-deterministic',
    schema: { fields: [] },
    defaultConfig: {},
    run: glossarySuggestionsMorphism,
  }
}
