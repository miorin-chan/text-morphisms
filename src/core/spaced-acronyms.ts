/**
 * Deterministic spaced single-character acronym merger (`A P I -> API`, `D S H -> DSH`,
 * `I o T -> IoT`, `I P V 6 -> IPv6`).
 *
 * Architectural role in `@miorin/text-morphisms`:
 * - Pure local deterministic rewrite morphism (zero LLM calls, zero network, zero host coupling).
 * - Zero runtime dependency on `@miorin/cs-ai-acronyms`; consumes any structurally compatible
 *   `AcronymCatalogueLike` directly or via `ctx.resolveRef('acronyms', refId)`.
 * - Designed as a standalone stage in a linear rewrite pipeline (e.g. running *before* an LLM
 *   dictation-refinement morphism so the model sees clean acronyms without wasting prompt budget).
 */

import type {
  ConfigSchema,
  MorphismContext,
  MorphismDefinition,
  MorphismResult,
  Patch,
} from './types.js'

export interface AcronymEntryLike {
  readonly term: string
  readonly source: string
}

export interface AcronymCatalogueLike {
  readonly entries: readonly AcronymEntryLike[]
  /** Disabled terms retained as protective Trie masks so e.g. disabling `iOS` prevents `i O S -> i OS`. */
  readonly disabled?: readonly string[]
}

export interface SpacedAcronymsConfig {
  /** Reference ID resolved via `ctx.resolveRef<AcronymCatalogueLike>('acronyms', catalogueRef)`. */
  readonly catalogueRef?: string
  /** Optional extra acronyms added inline in node configuration (highest priority over ref catalogue). */
  readonly extraAcronyms?: readonly string[]
  /** Optional acronyms explicitly disabled in node configuration (kept as protective masks). */
  readonly disabledAcronyms?: readonly string[]
  /** Whether emitted patches default to `preselect: true` (happy path). Default `true`. */
  readonly preselect?: boolean
}

type AcronymKind = 'upper' | 'mixed' | 'alnum'

interface Terminal {
  readonly to: string | null
  readonly source: string
  readonly ruleKey: string
  readonly kind: AcronymKind
}

interface TrieNode {
  readonly children: Map<string, TrieNode>
  terminal?: Terminal
}

export interface CompiledAcronymCatalogue {
  readonly root: TrieNode
}

const VALID_ACRONYM = /^(?=.*[A-Za-z])[A-Za-z0-9]{2,8}$/
const ALL_UPPER = /^[A-Z]+$/
const ALL_LETTERS = /^[A-Za-z]+$/
const ASCII_ALNUM = /^[A-Za-z0-9]$/
const ASCII_WORD_CHAR = /^[A-Za-z0-9_]$/
const SINGLE_HSPACE = /^\p{Zs}$/u
const OPERATOR_CHAR = /^[=+<>|&{}]$/
const CLAUSE_BREAK = /[，。！？；：、,.!?;:\r\n\ufffc]/u
const LEFT_CONTEXT_GUARD = /(?:选项|坐标|按键|快捷键|变量|字母表|分别|依次|逐个|逐一|按顺序)/u
const RIGHT_CONTEXT_GUARD = /(?:分别|依次|逐个|逐一|(?:这|那|两|三|四|五)个(?:选项|字母|按键|变量|坐标|版本|方案))/u
const KEEP_SPACE_GUARD = /(?:保留空格|用空格|加空格|分开写|空格(?:隔开|分开|分隔)|不要连写|别连写)/u
const LABEL_INTRODUCER = /^(?:option|grade|plan|step|type|part|group|class|level|section|track|case|choice|answer|item|column|row|point|version|tier|phase|stage|block|node|path|route|side|team|slot|zone|lane|band|bank|line|list|box|card|key|tab|room|gate|hall|wing|seat)s?$/i
const FIRST_PERSON_PREDICATE = /^(?:am|was|were|have|had|do|did|will|would|can|could|shall|should|may|might|must|think|thought|got|get|made|make|know|knew|see|saw|want|need|like|love|feel|felt|believe|guess|hope|mean|meant|learned|tried|went|came|took|gave|wrote|built|used|found|said|prefer|reviewed|chose|picked|kept|left|put|ran|run|don['’]t|didn['’]t|won['’]t|can['’]t|haven['’]t|wouldn['’]t|couldn['’]t|shouldn['’]t)$/i
const TECH_PHRASE_INTRODUCER = /^(?:the|a|an|my|our|your|their|his|her|this|that|new|open|using|via|with|for|on|in|to|of|by)$/i

function classifyAcronym(term: string): AcronymKind {
  if (ALL_UPPER.test(term)) return 'upper'
  if (ALL_LETTERS.test(term)) return 'mixed'
  return 'alnum'
}

function insertIntoTrie(root: TrieNode, term: string, terminal: Terminal): void {
  let node = root
  for (const ch of term.toLowerCase()) {
    let child = node.children.get(ch)
    if (!child) {
      child = { children: new Map() }
      node.children.set(ch, child)
    }
    node = child
  }
  node.terminal = terminal
}

const compileCache = new WeakMap<AcronymCatalogueLike, CompiledAcronymCatalogue>()

export function compileAcronymCatalogue(catalogue: AcronymCatalogueLike): CompiledAcronymCatalogue {
  const cached = compileCache.get(catalogue)
  if (cached) return cached

  const root: TrieNode = { children: new Map() }
  const activeKeys = new Set<string>()

  for (const entry of catalogue.entries) {
    const term = entry.term.trim()
    if (!VALID_ACRONYM.test(term)) continue
    const lower = term.toLowerCase()
    activeKeys.add(lower)
    insertIntoTrie(root, term, {
      to: term,
      source: entry.source,
      ruleKey: lower.split('').join(' '),
      kind: classifyAcronym(term),
    })
  }

  // Disabled terms stay in the Trie as null protective masks so e.g. disabling `iOS`
  // prevents `i O S` from degrading into `i OS`.
  for (const raw of catalogue.disabled ?? []) {
    const term = raw.trim()
    if (!VALID_ACRONYM.test(term)) continue
    const lower = term.toLowerCase()
    if (activeKeys.has(lower)) continue
    insertIntoTrie(root, term, {
      to: null,
      source: 'disabled',
      ruleKey: lower.split('').join(' '),
      kind: classifyAcronym(term),
    })
  }

  const compiled: CompiledAcronymCatalogue = { root }
  compileCache.set(catalogue, compiled)
  return compiled
}

function scanProtectedSpans(text: string): readonly (readonly [number, number])[] {
  const spans: [number, number][] = []
  let i = 0
  while (i < text.length) {
    // 1. Markdown fenced code blocks (``` or ~~~ at start of line, optionally indented up to 3 spaces).
    if (i === 0 || text[i - 1] === '\n') {
      const fenceMatch = /^ {0,3}(`{3,}|~{3,})/.exec(text.slice(i))
      if (fenceMatch) {
        const fenceChar = fenceMatch[1][0]
        const fenceLen = fenceMatch[1].length
        const start = i
        let cursor = text.indexOf('\n', i)
        if (cursor < 0) {
          spans.push([start, text.length])
          break
        }
        cursor++
        let closed = false
        while (cursor < text.length) {
          const lineEnd = text.indexOf('\n', cursor)
          const nextCursor = lineEnd < 0 ? text.length : lineEnd + 1
          const line = text.slice(cursor, lineEnd < 0 ? text.length : lineEnd).replace(/\r$/, '')
          const closeMatch = new RegExp(`^ {0,3}${fenceChar}{${fenceLen},}[ \\t]*$`).test(line)
          cursor = nextCursor
          if (closeMatch) { closed = true; break }
        }
        spans.push([start, closed ? cursor : text.length])
        i = closed ? cursor : text.length
        continue
      }
    }

    // 2. Inline code spans with matching backtick count.
    if (text[i] === '`') {
      let ticks = 0
      while (i + ticks < text.length && text[i + ticks] === '`') ticks++
      const opener = '`'.repeat(ticks)
      let search = i + ticks
      let close = -1
      while (search < text.length) {
        const idx = text.indexOf(opener, search)
        if (idx < 0) break
        // Ensure exact backtick count and no blank-line crossing.
        const beforeOk = text[idx - 1] !== '`'
        const afterOk = text[idx + ticks] !== '`'
        if (beforeOk && afterOk && !/\n\s*\n/.test(text.slice(i + ticks, idx))) {
          close = idx + ticks
          break
        }
        search = idx + 1
      }
      if (close > 0) {
        spans.push([i, close])
        i = close
        continue
      }
      i += ticks
      continue
    }

    // 3. URLs (http://, https://, file://).
    if ((text[i] === 'h' || text[i] === 'H' || text[i] === 'f' || text[i] === 'F')
      && /^(?:https?|file):\/\//i.test(text.slice(i, i + 10))) {
      const m = /^(?:https?|file):\/\/[^\s，。！？；：、（）「」『』“”‘’\[\]()\ufffc]+/i.exec(text.slice(i))
      if (m) {
        spans.push([i, i + m[0].length])
        i += m[0].length
        continue
      }
    }

    // 4. Paths and @mentions.
    if ((text[i] === '/' || text[i] === '\\' || text[i] === '@')
      && (i === 0 || /[\s，。！？；：、（）「」『』“”‘’\[\]()\ufffc]/.test(text[i - 1]))) {
      const m = /^[/\\@][^\s，。！？；：、（）「」『』“”‘’\[\]()\ufffc]+/.exec(text.slice(i))
      if (m) {
        spans.push([i, i + m[0].length])
        i += m[0].length
        continue
      }
    }

    i++
  }
  return spans
}

function protectedEndAt(spans: readonly (readonly [number, number])[], pos: number): number {
  for (const [start, end] of spans) {
    if (pos < start) return -1
    if (pos < end) return end
  }
  return -1
}

function isStandaloneAlnumAt(text: string, pos: number): boolean {
  if (pos < 0 || pos >= text.length) return false
  if (!ASCII_ALNUM.test(text[pos])) return false
  if (pos > 0 && ASCII_WORD_CHAR.test(text[pos - 1])) return false
  if (pos + 1 < text.length && ASCII_WORD_CHAR.test(text[pos + 1])) return false
  return true
}

function hasValidBoundaries(text: string, start: number, end: number): boolean {
  const prev = start > 0 ? text[start - 1] : ''
  const next = end < text.length ? text[end] : ''

  if (prev && ASCII_WORD_CHAR.test(prev)) return false
  if (next && ASCII_WORD_CHAR.test(next)) return false

  // Reject operand position next to assignment/comparison/bitwise operators (e.g. `x = A P I`).
  if (prev && SINGLE_HSPACE.test(prev) && start >= 2 && OPERATOR_CHAR.test(text[start - 2])) return false
  if (next && SINGLE_HSPACE.test(next) && end + 1 < text.length && OPERATOR_CHAR.test(text[end + 1])) return false
  if (prev && OPERATOR_CHAR.test(prev)) return false
  if (next && OPERATOR_CHAR.test(next)) return false

  // Reject function call `A P I()`, file extension `A P I.js`, path segment `A P I/v1`.
  if (next === '(') return false
  if (next === '.' && end + 1 < text.length && ASCII_WORD_CHAR.test(text[end + 1])) return false
  if ((next === '/' || next === '\\') && end + 1 < text.length && !/[\s，。！？；：、\ufffc]/.test(text[end + 1])) return false
  if (prev === '.' && start >= 2 && ASCII_WORD_CHAR.test(text[start - 2])) return false

  return true
}

function passesWholeRunGuard(
  text: string,
  start: number,
  end: number,
  chars: readonly string[],
): boolean {
  const letters = chars.filter(c => /[A-Za-z]/.test(c))
  const allLower = letters.length > 0 && letters.every(c => c >= 'a' && c <= 'z')

  // Left neighbor: single horizontal space + standalone single char.
  if (start >= 2 && SINGLE_HSPACE.test(text[start - 1]) && isStandaloneAlnumAt(text, start - 2)) {
    const leftCh = text[start - 2]
    if (allLower && /[A-Za-z]/.test(leftCh)) return false
    if (!allLower && leftCh >= 'A' && leftCh <= 'Z') return false
    if (/[0-9]/.test(chars[0]) && /[0-9]/.test(leftCh)) return false
  }

  // Right neighbor: single horizontal space + standalone single char.
  if (end + 1 < text.length && SINGLE_HSPACE.test(text[end]) && isStandaloneAlnumAt(text, end + 1)) {
    const rightCh = text[end + 1]
    if (allLower && /[A-Za-z]/.test(rightCh)) return false
    if (!allLower && rightCh >= 'A' && rightCh <= 'Z') return false
    if (/[0-9]/.test(chars[chars.length - 1]) && /[0-9]/.test(rightCh)) return false
  }

  return true
}

function nearestLatinWord(text: string, index: number, direction: -1 | 1): string | null {
  let cursor = index
  while (cursor >= 0 && cursor < text.length && SINGLE_HSPACE.test(text[cursor])) {
    cursor += direction
  }
  if (cursor < 0 || cursor >= text.length) return null
  if (!/[A-Za-z'’]/.test(text[cursor])) return null
  let left = cursor
  let right = cursor + 1
  while (left > 0 && /[A-Za-z'’]/.test(text[left - 1])) left--
  while (right < text.length && /[A-Za-z'’]/.test(text[right])) right++
  const word = text.slice(left, right)
  return /[A-Za-z]/.test(word) ? word : null
}

function adjacentToLatinWord(text: string, start: number, end: number): boolean {
  const left = nearestLatinWord(text, start - 1, -1)
  const right = nearestLatinWord(text, end, 1)
  return Boolean(left || right)
}

function passesSurfaceCasingGuard(
  text: string,
  start: number,
  end: number,
  chars: readonly string[],
  terminal: Terminal,
): boolean {
  if (terminal.to === null) return true
  const letters = chars.filter(c => /[A-Za-z]/.test(c))
  const allUpper = letters.length > 0 && letters.every(c => c >= 'A' && c <= 'Z')
  const allLower = letters.length > 0 && letters.every(c => c >= 'a' && c <= 'z')
  const exactCase = chars.every((c, i) => c === terminal.to![i])
  const allowLowerCjk = allLower && chars.length >= 3 && !adjacentToLatinWord(text, start, end)

  switch (terminal.kind) {
    case 'upper':
      return allUpper || allowLowerCjk
    case 'mixed':
      return allUpper || exactCase || allowLowerCjk
    case 'alnum':
      return allUpper || exactCase || allowLowerCjk
  }
}

function passesContextGuards(
  text: string,
  start: number,
  end: number,
  chars: readonly string[],
): boolean {
  const rawLeft = text.slice(Math.max(0, start - 20), start)
  const leftClause = rawLeft.split(CLAUSE_BREAK).at(-1) ?? ''
  const rawRight = text.slice(end, Math.min(text.length, end + 20))
  const rightClause = rawRight.split(CLAUSE_BREAK, 1)[0] ?? ''

  if (LEFT_CONTEXT_GUARD.test(leftClause)) return false
  if (RIGHT_CONTEXT_GUARD.test(rightClause)) return false
  if (KEEP_SPACE_GUARD.test(leftClause) || KEEP_SPACE_GUARD.test(rightClause)) return false

  // High-risk 2-letter guard for acronyms containing 'A' or 'I'.
  if (chars.length === 2 && (chars.includes('A') || chars.includes('I'))) {
    const leftWord = nearestLatinWord(text, start - 1, -1)
    const rightWord = nearestLatinWord(text, end, 1)
    if (leftWord && LABEL_INTRODUCER.test(leftWord)) return false
    if (chars[1] === 'I' && rightWord && FIRST_PERSON_PREDICATE.test(rightWord)) return false
    if (leftWord && rightWord && !TECH_PHRASE_INTRODUCER.test(leftWord)) return false
  }

  return true
}

export interface MatchSpacedAcronymsOptions {
  /** Default `true` (happy path). */
  readonly preselect?: boolean
}

/**
 * Pure deterministic matcher turning spaced single-character acronyms into UTF-16 `Patch[]`.
 */
export function matchSpacedAcronyms(
  text: string,
  catalogue: AcronymCatalogueLike | CompiledAcronymCatalogue,
  options?: MatchSpacedAcronymsOptions,
): readonly Patch[] {
  if (!text) return []
  const compiled = 'root' in catalogue ? catalogue : compileAcronymCatalogue(catalogue)
  const protectedSpans = scanProtectedSpans(text)
  const preselect = options?.preselect ?? true
  const patches: Patch[] = []

  let i = 0
  while (i < text.length) {
    const skipTo = protectedEndAt(protectedSpans, i)
    if (skipTo >= 0) { i = skipTo; continue }

    if (!isStandaloneAlnumAt(text, i)) { i++; continue }
    const firstKey = text[i].toLowerCase()
    const firstNode = compiled.root.children.get(firstKey)
    if (!firstNode) { i++; continue }
    let node: TrieNode = firstNode

    const chars: string[] = [text[i]]
    let cursor = i + 1
    let best: { readonly terminal: Terminal; readonly end: number; readonly chars: readonly string[] } | undefined

    while (cursor + 1 < text.length) {
      if (protectedEndAt(protectedSpans, cursor) >= 0 || protectedEndAt(protectedSpans, cursor + 1) >= 0) break
      if (!SINGLE_HSPACE.test(text[cursor])) break
      if (!isStandaloneAlnumAt(text, cursor + 1)) break
      const nextCh = text[cursor + 1]
      const nextNode: TrieNode | undefined = node.children.get(nextCh.toLowerCase())
      if (!nextNode) break
      node = nextNode
      chars.push(nextCh)
      cursor += 2
      if (node.terminal) {
        best = { terminal: node.terminal, end: cursor, chars: [...chars] }
      }
    }

    if (!best) { i++; continue }

    const { terminal, end, chars: matchedChars } = best
    if (!hasValidBoundaries(text, i, end)) { i++; continue }
    if (!passesWholeRunGuard(text, i, end, matchedChars)) { i++; continue }

    // Disabled protective masks consume their full span so e.g. disabled `iOS`
    // prevents `i O S` from degrading into `i OS`.
    if (terminal.to === null) {
      i = end
      continue
    }

    if (!passesSurfaceCasingGuard(text, i, end, matchedChars, terminal)) { i++; continue }
    if (!passesContextGuards(text, i, end, matchedChars)) { i++; continue }

    patches.push({
      start: i,
      end,
      to: terminal.to,
      preselect,
      meta: {
        source: terminal.source,
        ruleKey: terminal.ruleKey,
      },
    })
    i = end
  }

  return patches
}

export const SPACED_ACRONYMS_ID = 'spaced-acronyms'

export const SPACED_ACRONYMS_SCHEMA: ConfigSchema = {
  fields: [
    {
      key: 'catalogueRef',
      type: 'ref',
      refKind: 'acronyms',
      label: 'Acronym catalogue',
      description: 'Reference to the resolved acronym catalogue for the active scope.',
    },
    {
      key: 'extraAcronyms',
      type: 'stringList',
      label: 'Extra acronyms',
      description: 'Additional pure alphanumeric acronyms merged with highest priority.',
      default: [],
      maxItems: 500,
      itemMaxLength: 8,
    },
    {
      key: 'disabledAcronyms',
      type: 'stringList',
      label: 'Disabled acronyms',
      description: 'Acronyms muted for this node (retained as protective Trie masks).',
      default: [],
      maxItems: 500,
      itemMaxLength: 8,
    },
    {
      key: 'preselect',
      type: 'boolean',
      label: 'Preselect by default',
      description: 'Treat matched acronym merges as active on the happy path.',
      default: true,
    },
  ],
}

function mergeNodeCatalogue(
  base: AcronymCatalogueLike | undefined,
  extra: readonly string[] | undefined,
  disabled: readonly string[] | undefined,
): AcronymCatalogueLike {
  if (!extra?.length && !disabled?.length && base) return base
  const active = new Map<string, AcronymEntryLike>()
  const disabledMap = new Map<string, string>()

  for (const entry of base?.entries ?? []) {
    active.set(entry.term.toLowerCase(), entry)
  }
  for (const term of base?.disabled ?? []) {
    disabledMap.set(term.toLowerCase(), term)
  }
  for (const raw of extra ?? []) {
    const term = raw.trim()
    if (!VALID_ACRONYM.test(term)) continue
    const key = term.toLowerCase()
    active.set(key, { term, source: 'node' })
    disabledMap.delete(key)
  }
  for (const raw of disabled ?? []) {
    const term = raw.trim()
    if (!VALID_ACRONYM.test(term)) continue
    const key = term.toLowerCase()
    active.delete(key)
    disabledMap.set(key, term)
  }

  return {
    entries: [...active.values()],
    disabled: [...disabledMap.values()],
  }
}

function isAcronymCatalogueLike(value: unknown): value is AcronymCatalogueLike {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    && Array.isArray((value as { entries?: unknown }).entries)
}

export function spacedAcronymsMorphism(
  text: string,
  config: SpacedAcronymsConfig,
  ctx?: MorphismContext,
): MorphismResult {
  const resolved = config.catalogueRef ? ctx?.resolveRef?.('acronyms', config.catalogueRef) : undefined
  const base = isAcronymCatalogueLike(resolved) ? resolved : undefined
  const catalogue = mergeNodeCatalogue(base, config.extraAcronyms, config.disabledAcronyms)
  if (!catalogue.entries.length) return { patches: [] }
  const patches = matchSpacedAcronyms(text, catalogue, { preselect: config.preselect ?? true })
  return { patches }
}

export function createSpacedAcronymsDefinition(
  defaultCatalogueRef?: string,
): MorphismDefinition<SpacedAcronymsConfig> {
  return {
    id: SPACED_ACRONYMS_ID,
    label: 'Spaced acronyms',
    description: 'Merge spaced single-character technical acronyms using a strict multi-source catalogue.',
    role: 'rewrite',
    execution: 'local-deterministic',
    schema: SPACED_ACRONYMS_SCHEMA,
    defaultConfig: {
      ...(defaultCatalogueRef !== undefined ? { catalogueRef: defaultCatalogueRef } : {}),
      extraAcronyms: [],
      disabledAcronyms: [],
      preselect: true,
    },
    run: spacedAcronymsMorphism,
  }
}
