/**
 * Deterministic spaced single-character acronym merger (`A P I -> API`, `D S H -> DSH`,
 * `I o T -> IoT`, `I P V 6 -> IPv6`).
 *
 * Pure local deterministic rewrite morphism (zero LLM calls, zero network, zero runtime deps).
 */

import { protectedEndAt, scanProtectedSpans } from './protected-spans.js'
import type { ConfigSchema, MorphismContext, MorphismDefinition, MorphismResult, Patch } from './types.js'

export interface AcronymEntryLike {
  readonly term: string
  readonly source: string
}

export interface AcronymCatalogueLike {
  readonly entries: readonly AcronymEntryLike[]
  /** Disabled terms retained as protective Trie masks (e.g. disabling `iOS` prevents `i O S -> i OS`). */
  readonly disabled?: readonly string[]
}

export interface AcronymView extends AcronymCatalogueLike {
  /** Sorted, nonempty half-open UTF-16 spans reserved by explicit rules on this input. */
  protectedRanges(text: string): readonly { start: number; end: number }[]
}

export interface SpacedAcronymsConfig {
  readonly catalogueRef?: string
  readonly preselect?: boolean
}

type AcronymKind = 'upper' | 'mixed' | 'alnum'
interface Terminal { readonly to: string | null; readonly source: string; readonly ruleKey: string; readonly kind: AcronymKind }
interface TrieNode { readonly children: Map<string, TrieNode>; terminal?: Terminal }
export interface CompiledAcronymCatalogue { readonly root: TrieNode }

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
const LABEL_INTRODUCER = /^(?:option|grade|plan|step|type|part|group|class|level|section|track|case|choice|item|column|row|point|version|tier|phase|stage)s?$/i
const FIRST_PERSON_PREDICATE = /^(?:am|was|were|have|had|do|did|will|would|can|could|shall|should|may|might|must|think|thought|got|get|made|make|know|knew|see|saw|want|need|like|feel|felt|believe|guess|hope|mean|learned|tried|went|came|took|gave|wrote|built|used|found|said|prefer|reviewed|don['’]t|didn['’]t|won['’]t|can['’]t)$/i
const TECH_PHRASE_INTRODUCER = /^(?:the|a|an|my|our|your|their|his|her|this|that|new|open|using|via|with|for|on|in|to|of|by)$/i

const classifyAcronym = (term: string): AcronymKind =>
  ALL_UPPER.test(term) ? 'upper' : ALL_LETTERS.test(term) ? 'mixed' : 'alnum'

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
    insertIntoTrie(root, term, { to: term, source: entry.source, ruleKey: lower.split('').join(' '), kind: classifyAcronym(term) })
  }
  for (const raw of catalogue.disabled ?? []) {
    const term = raw.trim()
    const lower = term.toLowerCase()
    if (!VALID_ACRONYM.test(term) || activeKeys.has(lower)) continue
    insertIntoTrie(root, term, { to: null, source: 'disabled', ruleKey: lower.split('').join(' '), kind: classifyAcronym(term) })
  }

  const compiled: CompiledAcronymCatalogue = { root }
  compileCache.set(catalogue, compiled)
  return compiled
}

function isStandaloneAlnumAt(text: string, pos: number): boolean {
  return pos >= 0 && pos < text.length && ASCII_ALNUM.test(text[pos])
    && !(pos > 0 && ASCII_WORD_CHAR.test(text[pos - 1]))
    && !(pos + 1 < text.length && ASCII_WORD_CHAR.test(text[pos + 1]))
}

function hasValidBoundaries(text: string, start: number, end: number): boolean {
  const prev = start > 0 ? text[start - 1] : ''
  const next = end < text.length ? text[end] : ''
  if ((prev && (ASCII_WORD_CHAR.test(prev) || OPERATOR_CHAR.test(prev)))
    || (next && (ASCII_WORD_CHAR.test(next) || OPERATOR_CHAR.test(next)))) return false
  if (prev && SINGLE_HSPACE.test(prev) && start >= 2 && OPERATOR_CHAR.test(text[start - 2])) return false
  if (next && SINGLE_HSPACE.test(next) && end + 1 < text.length && OPERATOR_CHAR.test(text[end + 1])) return false
  if (next === '(') return false
  if (next === '.' && end + 1 < text.length && ASCII_WORD_CHAR.test(text[end + 1])) return false
  if (prev === '.' && start >= 2 && ASCII_WORD_CHAR.test(text[start - 2])) return false
  if ((next === '/' || next === '\\') && end + 1 < text.length && !/[\s，。！？；：、\ufffc]/.test(text[end + 1])) return false
  return true
}

function passesWholeRunGuard(text: string, start: number, end: number, chars: readonly string[]): boolean {
  const letters = chars.filter(c => /[A-Za-z]/.test(c))
  const allLower = letters.length > 0 && letters.every(c => c >= 'a' && c <= 'z')
  const checkNeighbor = (spacePos: number, charPos: number, edgeChar: string) => {
    if (spacePos < 0 || charPos < 0 || charPos >= text.length) return true
    if (!SINGLE_HSPACE.test(text[spacePos]) || !isStandaloneAlnumAt(text, charPos)) return true
    const ch = text[charPos]
    if (allLower && /[A-Za-z]/.test(ch)) return false
    if (!allLower && ch >= 'A' && ch <= 'Z') return false
    if (/[0-9]/.test(edgeChar) && /[0-9]/.test(ch)) return false
    return true
  }
  return checkNeighbor(start - 1, start - 2, chars[0]) && checkNeighbor(end, end + 1, chars[chars.length - 1])
}

function nearestLatinWord(text: string, index: number, direction: -1 | 1): string | null {
  let cursor = index
  while (cursor >= 0 && cursor < text.length && SINGLE_HSPACE.test(text[cursor])) cursor += direction
  if (cursor < 0 || cursor >= text.length || !/[A-Za-z'’]/.test(text[cursor])) return null
  let left = cursor
  let right = cursor + 1
  while (left > 0 && /[A-Za-z'’]/.test(text[left - 1])) left--
  while (right < text.length && /[A-Za-z'’]/.test(text[right])) right++
  const word = text.slice(left, right)
  return /[A-Za-z]/.test(word) ? word : null
}

function passesSurfaceCasingGuard(text: string, start: number, end: number, chars: readonly string[], terminal: Terminal): boolean {
  if (terminal.to === null) return true
  const letters = chars.filter(c => /[A-Za-z]/.test(c))
  const allUpper = letters.length > 0 && letters.every(c => c >= 'A' && c <= 'Z')
  const allLower = letters.length > 0 && letters.every(c => c >= 'a' && c <= 'z')
  const allowLowerCjk = allLower && chars.length >= 3 && !nearestLatinWord(text, start - 1, -1) && !nearestLatinWord(text, end, 1)
  if (terminal.kind === 'upper') return allUpper || allowLowerCjk
  return allUpper || allowLowerCjk || chars.every((c, i) => c === terminal.to![i])
}

function passesContextGuards(text: string, start: number, end: number, chars: readonly string[]): boolean {
  const leftClause = text.slice(Math.max(0, start - 20), start).split(CLAUSE_BREAK).at(-1) ?? ''
  const rightClause = text.slice(end, Math.min(text.length, end + 20)).split(CLAUSE_BREAK, 1)[0] ?? ''
  if (LEFT_CONTEXT_GUARD.test(leftClause) || RIGHT_CONTEXT_GUARD.test(rightClause)) return false
  if (KEEP_SPACE_GUARD.test(leftClause) || KEEP_SPACE_GUARD.test(rightClause)) return false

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
  readonly preselect?: boolean
}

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

    const firstNode = compiled.root.children.get(text[i].toLowerCase())
    if (!firstNode) { i++; continue }
    let node: TrieNode = firstNode
    const chars: string[] = [text[i]]
    let cursor = i + 1
    let best: { readonly terminal: Terminal; readonly end: number; readonly chars: readonly string[] } | undefined

    while (cursor + 1 < text.length) {
      if (protectedEndAt(protectedSpans, cursor) >= 0 || protectedEndAt(protectedSpans, cursor + 1) >= 0) break
      if (!SINGLE_HSPACE.test(text[cursor]) || !isStandaloneAlnumAt(text, cursor + 1)) break
      const nextCh = text[cursor + 1]
      const nextNode: TrieNode | undefined = node.children.get(nextCh.toLowerCase())
      if (!nextNode) break
      node = nextNode
      chars.push(nextCh)
      cursor += 2
      if (node.terminal) best = { terminal: node.terminal, end: cursor, chars: [...chars] }
    }

    if (!best) { i++; continue }
    const { terminal, end, chars: matchedChars } = best
    if (!hasValidBoundaries(text, i, end) || !passesWholeRunGuard(text, i, end, matchedChars)) { i++; continue }
    if (terminal.to === null) { i = end; continue }
    if (!passesSurfaceCasingGuard(text, i, end, matchedChars, terminal) || !passesContextGuards(text, i, end, matchedChars)) { i++; continue }

    patches.push({ start: i, end, to: terminal.to, preselect, meta: { source: terminal.source, ruleKey: terminal.ruleKey } })
    i = end
  }

  return patches
}

export const SPACED_ACRONYMS_ID = 'spaced-acronyms'

export const SPACED_ACRONYMS_SCHEMA: ConfigSchema = {
  fields: [
    { key: 'catalogueRef', type: 'ref', refKind: 'acronyms', label: 'Acronym catalogue', description: 'Reference to the resolved acronym catalogue for the active scope.', default: 'active' },
    { key: 'preselect', type: 'boolean', label: 'Preselect by default', description: 'Treat matched acronym merges as active on the happy path.', default: true },
  ],
}

function isAcronymCatalogueLike(value: unknown): value is AcronymCatalogueLike | AcronymView {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    && Array.isArray((value as { entries?: unknown }).entries)
}

export function spacedAcronymsMorphism(
  text: string,
  config: SpacedAcronymsConfig,
  ctx?: MorphismContext,
): MorphismResult {
  const view = ctx?.resolveRef?.('acronyms', config.catalogueRef ?? 'active')
  if (!isAcronymCatalogueLike(view) || !view.entries.length) return { patches: [] }
  const patches = matchSpacedAcronyms(text, view, config)
  if (!patches.length || !('protectedRanges' in view)) return { patches }

  // Resolve whole runs before excluding spans so a protected suffix cannot expose a shorter match.
  const ranges = view.protectedRanges(text)
  let i = 0
  const unprotected = patches.filter(({ start, end }) => {
    while (i < ranges.length && ranges[i].end <= start) i++
    return i === ranges.length || ranges[i].start >= end
  })
  return { patches: unprotected }
}

export function createSpacedAcronymsDefinition(defaultCatalogueRef = 'active'): MorphismDefinition<SpacedAcronymsConfig> {
  return {
    id: SPACED_ACRONYMS_ID,
    label: 'Spaced acronyms',
    description: 'Merge spaced single-character technical acronyms using a strict multi-source catalogue.',
    role: 'rewrite',
    execution: 'local-deterministic',
    schema: SPACED_ACRONYMS_SCHEMA,
    defaultConfig: { catalogueRef: defaultCatalogueRef, preselect: true },
    run: spacedAcronymsMorphism,
  }
}
