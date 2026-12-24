/**
 * Built-in `sentence-chunks` segment morphism.
 *
 * Splits prose lines into sentence-sized UTF-16 spans (splitting only overlong
 * run-on sentences at top-level clause delimiters) and merges tiny fragments
 * and explicit self-corrections backward so downstream chunk-scoped passes
 * (such as small polishing models) keep correction context together.
 */

import type {
  ConfigSchema,
  MorphismContext,
  SegmentMorphismDefinition,
  SegmentResult,
  SegmentSpan,
  TextSpan,
} from './types.js'

export const SENTENCE_CHUNKS_ID = 'sentence-chunks'

export type TrailingPunctuationPolicy = 'keep' | 'strip-period' | 'strip-all'

export interface SentenceChunksConfig {
  readonly minUnits: number
  readonly maxUnits: number
  readonly mergeRepairs: boolean
  readonly trailingPunctuation: TrailingPunctuationPolicy
}

export const DEFAULT_SENTENCE_CHUNKS_CONFIG: SentenceChunksConfig = {
  minUnits: 8,
  maxUnits: 48,
  mergeRepairs: true,
  trailingPunctuation: 'keep',
}

export const SENTENCE_CHUNKS_SCHEMA: ConfigSchema = {
  fields: [
    {
      key: 'trailingPunctuation',
      label: 'Ending punctuation',
      description: 'Mechanically omit trailing punctuation on the final chunk of each line without altering model prompts.',
      type: 'enum',
      default: DEFAULT_SENTENCE_CHUNKS_CONFIG.trailingPunctuation,
      options: [
        { value: 'keep', label: 'Keep' },
        { value: 'strip-period', label: 'Omit period (. / 。)' },
        { value: 'strip-all', label: 'Omit all ending punctuation' },
      ],
    },
    {
      key: 'mergeRepairs',
      label: 'Merge self-corrections',
      description: 'Keep explicit self-correction sentences attached to the preceding chunk.',
      type: 'boolean',
      default: DEFAULT_SENTENCE_CHUNKS_CONFIG.mergeRepairs,
    },
    {
      key: 'minUnits',
      label: 'Minimum chunk units',
      description: 'Short sentences below this lexical unit count merge with a neighbor (1 CJK char or 1 word = 1 unit).',
      type: 'number',
      default: DEFAULT_SENTENCE_CHUNKS_CONFIG.minUnits,
      min: 1,
      max: 200,
      integer: true,
    },
    {
      key: 'maxUnits',
      label: 'Maximum chunk units',
      description: 'Sentences above this lexical unit count split at top-level clause punctuation.',
      type: 'number',
      default: DEFAULT_SENTENCE_CHUNKS_CONFIG.maxUnits,
      min: 4,
      max: 500,
      integer: true,
    },
  ],
}

const WORD_ATOM = '(?:(?![\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Thai}])[\\p{L}\\p{N}])'
const LEXICAL_UNIT = new RegExp(
  `[\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Thai}]|${WORD_ATOM}+(?:['’]${WORD_ATOM}+)*`,
  'gu',
)

/**
 * Count lexical units across scripts: 1 CJK/Kana/Thai character = 1 unit;
 * 1 space-delimited alphabetic/numeric word = 1 unit; punctuation/whitespace = 0.
 */
export function countLexicalUnits(text: string): number {
  let count = 0
  LEXICAL_UNIT.lastIndex = 0
  while (LEXICAL_UNIT.exec(text) !== null) count++
  return count
}

const FENCE_OPEN = /^[ \t]{0,3}(`{3,}|~{3,})(.*)$/
const FENCE_CLOSE = /^[ \t]{0,3}(`{3,}|~{3,})[ \t]*$/
const LINE_BREAK = /\r\n|[\r\n\u2028\u2029]/g
const URL_PATTERN = /https?:\/\/[^\s<>\]）】」』”’"]+/gi
const TRAILING_URL_PUNCT = /[.,!?;:)\]}"'’”」』】。！？；，、]+$/u

const CJK_SENTENCE_END = /[。！？；]/u
const ASCII_SENTENCE_END = /[.!?]/
const CLOSING_DELIM = /[”’」』）)\]】"'》〉]/u
const DIGIT = /[0-9]/
const WORD_CHAR = /[\p{L}\p{N}]/u
const LATIN_OR_DIGIT = /[A-Za-z0-9]/

const ABBREVIATIONS = new Set([
  'etc', 'vs', 'cf', 'al', 'mr', 'mrs', 'ms', 'dr', 'prof',
  'jr', 'sr', 'st', 'no', 'fig', 'inc', 'ltd', 'co', 'corp',
  'p', 'pp', 'vol', 'ch', 'sec',
])
const DOTTED_ABBR = /(?:^|[^\p{L}\p{N}])(?:e\.g|i\.e)$/iu
const SINGLE_INITIAL = /(?:^|[\s([{"'“‘「『（【])([A-Z])$/
const HTML_ENTITY_TAIL = /&[A-Za-z0-9#]+$/

const OPEN_TO_CLOSE = new Map<string, string>([
  ['(', ')'],
  ['（', '）'],
  ['[', ']'],
  ['【', '】'],
  ['「', '」'],
  ['『', '』'],
  ['“', '”'],
  ['‘', '’'],
  ['《', '》'],
  ['〈', '〉'],
])
const CLOSE_CHARS = new Set(OPEN_TO_CLOSE.values())

const LEADING_WRAP = /^[\s"'“‘「『（【([《〈]+/u
const ZH_REPAIR_CUE = /^(?:(?:啊|呃|哦|嗯|哎|唉|诶)[，,、\s]*)?(?:不对(?=$|[，,、。！？；：:!\s])|不是(?=[，,、。！？；：:!\s])|算了(?=$|[，,、。！？；：:!\s])|说错了|打错了|写错了|听错了|口误|更正一下|改一下口|我改一下|我是说|我的意思是|我意思是|重新说(?:一下|一遍)?|换句话说|哦不(?=$|[，,、。！？；：:!\s])|啊不(?=$|[，,、。！？；：:!\s])|哎不对|哎不(?=$|[，,、。！？；：:!\s]))/u
const EN_REPAIR_CUE = /^(?:(?:oh|um|uh|ah|er)[,.\s]+)?(?:(?:no|nope)[,;\s]+(?:wait|sorry|actually|i\s+mean|i\s+meant)\b|wait[,;\s]+(?:no|nope|actually|sorry|i\s+mean|i\s+meant)\b|actually[,;\s]+(?:no|nope|wait|make\s+that|never\s*mind|i\s+mean|i\s+meant)\b|scratch\s+that\b|never\s*mind\b|i\s+mean\b|i\s+meant\b|sorry[,;\s]+(?:i\s+mean|i\s+meant|make\s+that|no|actually)\b|make\s+that\b|correction[,:\s]+)/i

function startsWithRepairCue(slice: string): boolean {
  const cleaned = slice.replace(LEADING_WRAP, '')
  return ZH_REPAIR_CUE.test(cleaned) || EN_REPAIR_CUE.test(cleaned)
}

function trimSpan(text: string, start: number, end: number): TextSpan | undefined {
  let s = start
  let e = end
  while (s < e && /\s/u.test(text[s])) s++
  while (e > s && /\s/u.test(text[e - 1])) e--
  return s < e ? { start: s, end: e } : undefined
}

function iterProseLines(text: string): TextSpan[] {
  const lines: TextSpan[] = []
  let fence: { readonly char: string; readonly length: number } | undefined
  let cursor = 0

  while (cursor <= text.length) {
    LINE_BREAK.lastIndex = cursor
    const match = LINE_BREAK.exec(text)
    const lineEnd = match ? match.index : text.length
    const nextCursor = match ? match.index + match[0].length : text.length + 1
    const lineText = text.slice(cursor, lineEnd)

    if (fence) {
      const close = FENCE_CLOSE.exec(lineText)
      if (close && close[1][0] === fence.char && close[1].length >= fence.length) {
        fence = undefined
      }
    } else {
      const open = FENCE_OPEN.exec(lineText)
      const isFenceOpen = open && (open[1][0] === '~' || !open[2].includes('`'))
      if (isFenceOpen) {
        fence = { char: open[1][0], length: open[1].length }
      } else {
        const trimmed = trimSpan(text, cursor, lineEnd)
        if (trimmed) lines.push(trimmed)
      }
    }

    cursor = nextCursor
  }

  return lines
}

function mergeRanges(ranges: TextSpan[]): TextSpan[] {
  if (ranges.length <= 1) return ranges
  ranges.sort((a, b) => a.start - b.start || b.end - a.end)
  const merged: TextSpan[] = [ranges[0]]
  for (let i = 1; i < ranges.length; i++) {
    const prev = merged[merged.length - 1]
    const curr = ranges[i]
    if (curr.start <= prev.end) {
      if (curr.end > prev.end) merged[merged.length - 1] = { start: prev.start, end: curr.end }
    } else {
      merged.push(curr)
    }
  }
  return merged
}

function findCodeAndUrlRanges(line: string): TextSpan[] {
  const ranges: TextSpan[] = []
  // CommonMark-style matching backtick spans.
  let i = 0
  while (i < line.length) {
    if (line[i] !== '`') { i++; continue }
    let ticks = 0
    while (i + ticks < line.length && line[i + ticks] === '`') ticks++
    const closePattern = '`'.repeat(ticks)
    let search = i + ticks
    let found = -1
    while (search < line.length) {
      const idx = line.indexOf(closePattern, search)
      if (idx < 0) break
      let run = 0
      while (idx + run < line.length && line[idx + run] === '`') run++
      if (run === ticks) { found = idx; break }
      search = idx + run
    }
    if (found >= 0) {
      ranges.push({ start: i, end: found + ticks })
      i = found + ticks
    } else {
      i += ticks
    }
  }

  // URLs outside inline backtick spans.
  const codeRanges = mergeRanges(ranges)
  const inCode = (pos: number) => codeRanges.some(r => pos >= r.start && pos < r.end)
  URL_PATTERN.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = URL_PATTERN.exec(line)) !== null) {
    if (inCode(match.index)) continue
    const cleaned = match[0].replace(TRAILING_URL_PUNCT, '')
    if (cleaned.length > 0) {
      ranges.push({ start: match.index, end: match.index + cleaned.length })
    }
  }
  return mergeRanges(ranges)
}

function findLastOpen(stack: readonly { readonly close: string; readonly start: number }[], close: string): number {
  for (let idx = stack.length - 1; idx >= 0; idx--) {
    if (stack[idx].close === close) return idx
  }
  return -1
}

function findProtectedRanges(line: string, effectiveMax: number): {
  readonly codeAndUrls: readonly TextSpan[]
  readonly all: readonly TextSpan[]
} {
  const codeAndUrls = findCodeAndUrlRanges(line)
  const pairs: TextSpan[] = [...codeAndUrls]
  const stack: { readonly close: string; readonly start: number }[] = []

  let rangeIdx = 0
  let i = 0
  while (i < line.length) {
    while (rangeIdx < codeAndUrls.length && codeAndUrls[rangeIdx].end <= i) rangeIdx++
    if (rangeIdx < codeAndUrls.length && i >= codeAndUrls[rangeIdx].start) {
      i = codeAndUrls[rangeIdx].end
      continue
    }
    const ch = line[i]
    if (ch === '"') {
      const openIdx = findLastOpen(stack, '"')
      if (openIdx >= 0) {
        const opened = stack.splice(openIdx, 1)[0]
        if (countLexicalUnits(line.slice(opened.start, i + 1)) <= effectiveMax) {
          pairs.push({ start: opened.start, end: i + 1 })
        }
      } else {
        stack.push({ close: '"', start: i })
      }
    } else if (OPEN_TO_CLOSE.has(ch)) {
      stack.push({ close: OPEN_TO_CLOSE.get(ch)!, start: i })
    } else if (CLOSE_CHARS.has(ch)) {
      const openIdx = findLastOpen(stack, ch)
      if (openIdx >= 0) {
        const opened = stack.splice(openIdx, 1)[0]
        if (countLexicalUnits(line.slice(opened.start, i + 1)) <= effectiveMax) {
          pairs.push({ start: opened.start, end: i + 1 })
        }
      }
    }
    i++
  }

  return { codeAndUrls, all: mergeRanges(pairs) }
}

function isProtectedDot(line: string, pos: number): boolean {
  const prev = pos > 0 ? line[pos - 1] : undefined
  const next = pos + 1 < line.length ? line[pos + 1] : undefined

  // Ellipsis or multi-dot sequence (`..`, `...`): handled as clause split only when overlong.
  if (prev === '.' || next === '.') return true
  // Decimal numbers (`3.14`), versions/paths (`v0.4.0`, `foo.ts`), or domain names.
  if (prev && next && WORD_CHAR.test(prev) && WORD_CHAR.test(next)) return true
  if (prev && LATIN_OR_DIGIT.test(prev) && next && LATIN_OR_DIGIT.test(next)) return true
  // Non-whitespace after dot other than closing punctuation is usually part of a token (e.g. `.ts`).
  if (next && !/\s/u.test(next) && !CLOSING_DELIM.test(next) && !ASCII_SENTENCE_END.test(next) && !CJK_SENTENCE_END.test(next)) {
    return true
  }

  const before = line.slice(0, pos)
  if (DOTTED_ABBR.test(before)) return true
  if (SINGLE_INITIAL.test(before)) return true
  const wordMatch = /([A-Za-z]+)$/.exec(before)
  if (wordMatch && ABBREVIATIONS.has(wordMatch[1].toLowerCase())) return true

  return false
}

function splitPrimarySentences(line: string, protectedRanges: readonly TextSpan[]): TextSpan[] {
  const sentences: TextSpan[] = []
  let rangeIdx = 0
  let sentStart = 0
  let i = 0

  while (i < line.length) {
    while (rangeIdx < protectedRanges.length && protectedRanges[rangeIdx].end <= i) rangeIdx++
    if (rangeIdx < protectedRanges.length && i >= protectedRanges[rangeIdx].start) {
      i = protectedRanges[rangeIdx].end
      continue
    }

    const ch = line[i]
    let end = -1

    if (CJK_SENTENCE_END.test(ch)) {
      end = i + 1
      while (end < line.length && (CJK_SENTENCE_END.test(line[end]) || ASCII_SENTENCE_END.test(line[end]))) end++
    } else if (ch === ';') {
      if (!HTML_ENTITY_TAIL.test(line.slice(0, i))) end = i + 1
    } else if (ASCII_SENTENCE_END.test(ch)) {
      if (ch === '.' && isProtectedDot(line, i)) {
        i++
        continue
      }
      end = i + 1
      while (end < line.length && (ASCII_SENTENCE_END.test(line[end]) || CJK_SENTENCE_END.test(line[end]))) end++
    }

    if (end > 0) {
      while (end < line.length && CLOSING_DELIM.test(line[end])) end++
      const span = trimSpan(line, sentStart, end)
      if (span) sentences.push(span)
      sentStart = end
      i = end
      continue
    }

    i++
  }

  const tail = trimSpan(line, sentStart, line.length)
  if (tail) sentences.push(tail)
  return sentences
}

function isClauseDelimiterAt(line: string, pos: number): number {
  const ch = line[pos]
  if (ch === '…') {
    let end = pos + 1
    while (end < line.length && line[end] === '…') end++
    return end
  }
  if (ch === '.' && line[pos + 1] === '.' && line[pos + 2] === '.') {
    let end = pos + 3
    while (end < line.length && line[end] === '.') end++
    return end
  }
  if (ch === '，' || ch === '、' || ch === '；') {
    let end = pos + 1
    while (end < line.length && /[，,、：:；;]/u.test(line[end])) end++
    return end
  }
  if (ch === ',' || ch === ':' || ch === '：') {
    const prev = pos > 0 ? line[pos - 1] : undefined
    const next = pos + 1 < line.length ? line[pos + 1] : undefined
    if (prev && next && DIGIT.test(prev) && DIGIT.test(next)) return -1
    let end = pos + 1
    while (end < line.length && /[，,、：:；;]/u.test(line[end])) end++
    return end
  }
  if (ch === ';' && !HTML_ENTITY_TAIL.test(line.slice(0, pos))) {
    let end = pos + 1
    while (end < line.length && /[，,、：:；;]/u.test(line[end])) end++
    return end
  }
  return -1
}

function splitOverlongSentence(
  line: string,
  span: TextSpan,
  protectedRanges: readonly TextSpan[],
  minUnits: number,
  effectiveMax: number,
): TextSpan[] {
  const clauses: TextSpan[] = []
  let rangeIdx = 0
  let partStart = span.start
  let i = span.start

  while (i < span.end) {
    while (rangeIdx < protectedRanges.length && protectedRanges[rangeIdx].end <= i) rangeIdx++
    if (rangeIdx < protectedRanges.length && i >= protectedRanges[rangeIdx].start) {
      i = Math.min(span.end, protectedRanges[rangeIdx].end)
      continue
    }
    const delimEnd = isClauseDelimiterAt(line, i)
    if (delimEnd > 0 && delimEnd <= span.end) {
      const part = trimSpan(line, partStart, delimEnd)
      if (part) clauses.push(part)
      partStart = delimEnd
      i = delimEnd
      continue
    }
    i++
  }

  const tail = trimSpan(line, partStart, span.end)
  if (tail) clauses.push(tail)
  if (clauses.length <= 1) return [span]

  const packed: { start: number; end: number; units: number }[] = []
  for (const clause of clauses) {
    const clauseUnits = countLexicalUnits(line.slice(clause.start, clause.end))
    const prev = packed.at(-1)
    if (prev && prev.units + clauseUnits <= effectiveMax) {
      packed[packed.length - 1] = { start: prev.start, end: clause.end, units: prev.units + clauseUnits }
    } else {
      packed.push({ start: clause.start, end: clause.end, units: clauseUnits })
    }
  }

  if (packed.length >= 2 && packed[packed.length - 1].units < minUnits) {
    const last = packed.pop()!
    const prev = packed[packed.length - 1]
    packed[packed.length - 1] = { start: prev.start, end: last.end, units: prev.units + last.units }
  }

  return packed.map(({ start, end }) => ({ start, end }))
}

const ALL_TRAILING_PUNCT = /[！？；，、!?;,]/u
const DOTTED_INITIAL_TAIL = /\.[A-Za-z]$/

/**
 * Return how many trailing UTF-16 code units should be stripped from `spanText`
 * under `policy`, preserving code spans, ellipses, abbreviations, dotted initials,
 * decimals/versions, and closing quotes or brackets.
 */
export function trailingPunctuationLength(
  spanText: string,
  policy: TrailingPunctuationPolicy,
): number {
  if (!spanText || policy === 'keep') return 0
  const codeRanges = findCodeAndUrlRanges(spanText)
  const inCode = (pos: number) => codeRanges.some(range => pos >= range.start && pos < range.end)
  let end = spanText.length

  while (end > 0) {
    const pos = end - 1
    if (inCode(pos)) break
    const ch = spanText[pos]
    if (ch === '。') {
      end--
      continue
    }
    if (ch === '.') {
      if (isProtectedDot(spanText, pos) || DOTTED_INITIAL_TAIL.test(spanText.slice(0, pos))) break
      end--
      continue
    }
    if (policy === 'strip-all' && ALL_TRAILING_PUNCT.test(ch)) {
      end--
      continue
    }
    break
  }

  const removeLen = spanText.length - end
  return removeLen > 0 && removeLen < spanText.length ? removeLen : 0
}

/**
 * Segment `text` into sentence-sized UTF-16 spans with short-fragment and
 * explicit self-correction backward merging.
 */
export function segmentSentenceChunks(
  text: string,
  config?: Partial<SentenceChunksConfig>,
): readonly SegmentSpan[] {
  if (!text) return []
  const minUnits = config?.minUnits ?? DEFAULT_SENTENCE_CHUNKS_CONFIG.minUnits
  const maxUnits = config?.maxUnits ?? DEFAULT_SENTENCE_CHUNKS_CONFIG.maxUnits
  const mergeRepairs = config?.mergeRepairs ?? DEFAULT_SENTENCE_CHUNKS_CONFIG.mergeRepairs
  const trailingPunctuation = config?.trailingPunctuation ?? DEFAULT_SENTENCE_CHUNKS_CONFIG.trailingPunctuation
  const effectiveMax = Math.max(minUnits, maxUnits)
  const repairCeiling = effectiveMax + Math.max(minUnits, Math.ceil(effectiveMax * 0.5))

  const result: SegmentSpan[] = []

  for (const lineSpan of iterProseLines(text)) {
    const line = text.slice(lineSpan.start, lineSpan.end)
    if (countLexicalUnits(line) === 0) continue

    const protectedRanges = findProtectedRanges(line, effectiveMax)
    const primary = splitPrimarySentences(line, protectedRanges.all)
    const expanded: { start: number; end: number; units: number }[] = []

    for (const sent of primary) {
      const sentUnits = countLexicalUnits(line.slice(sent.start, sent.end))
      if (sentUnits === 0) continue
      if (sentUnits > effectiveMax) {
        for (const sub of splitOverlongSentence(line, sent, protectedRanges.all, minUnits, effectiveMax)) {
          const units = countLexicalUnits(line.slice(sub.start, sub.end))
          if (units > 0) expanded.push({ start: sub.start, end: sub.end, units })
        }
      } else {
        expanded.push({ start: sent.start, end: sent.end, units: sentUnits })
      }
    }

    if (!expanded.length) continue

    const merged: { start: number; end: number; units: number }[] = [expanded[0]]
    for (let i = 1; i < expanded.length; i++) {
      const curr = expanded[i]
      const prev = merged[merged.length - 1]
      const isLast = i === expanded.length - 1
      const repair = mergeRepairs && startsWithRepairCue(line.slice(curr.start, curr.end))
      const shouldMerge =
        prev.units < minUnits
        || (curr.units < minUnits && (isLast || prev.units + curr.units <= repairCeiling))
        || (repair && prev.units + curr.units <= repairCeiling)

      if (shouldMerge) {
        merged[merged.length - 1] = {
          start: prev.start,
          end: curr.end,
          units: countLexicalUnits(line.slice(prev.start, curr.end)),
        }
      } else {
        merged.push(curr)
      }
    }

    for (let j = 0; j < merged.length; j++) {
      const chunk = merged[j]
      const trimmed = trimSpan(text, lineSpan.start + chunk.start, lineSpan.start + chunk.end)
      if (!trimmed) continue
      const isLineEnd = j === merged.length - 1
      result.push(
        isLineEnd && trailingPunctuation !== 'keep'
          ? { ...trimmed, trimEndLength: slice => trailingPunctuationLength(slice, trailingPunctuation) }
          : trimmed,
      )
    }
  }

  return result
}

export function sentenceChunksSegmenter(
  text: string,
  config: SentenceChunksConfig,
  _ctx?: MorphismContext,
): SegmentResult {
  return { spans: segmentSentenceChunks(text, config) }
}

export function createSentenceChunksDefinition(): SegmentMorphismDefinition<SentenceChunksConfig> {
  return {
    id: SENTENCE_CHUNKS_ID,
    label: 'Sentence chunks',
    description: 'Split prose into short sentence chunks and merge tiny or self-correction fragments back.',
    role: 'segment',
    execution: 'local-deterministic',
    schema: SENTENCE_CHUNKS_SCHEMA,
    defaultConfig: { ...DEFAULT_SENTENCE_CHUNKS_CONFIG },
    run: sentenceChunksSegmenter,
  }
}
