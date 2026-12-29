/**
 * Deterministic conservative Chinese numeral → Arabic numeral converter.
 *
 * Converts exact compound integers (>= 2 chars), serial single-digit runs
 * (e.g. `四零六零 -> 4060`, `二〇二六 -> 2026`), decimals/spoken versions including
 * ASR half-converted mixed Arabic-Chinese forms (e.g. `零点零五 -> 0.05`,
 * `0点05 -> 0.05`, `1.8点0 -> 1.8.0`, `Qwen3点5B -> Qwen3.5B`),
 * common aspect ratios (`四比三 -> 4:3`, `16比九 -> 16:9`), and
 * percentages/per-milles (e.g. `百分之五 -> 5%`, `百分之5 -> 5%`, `千分之十 -> 10‰`).
 * Preserves standalone single-character numerals, bare multipliers, idioms,
 * approximations, colloquial shorthand, clock times, and protected code/URL spans.
 */

import { protectedEndAt, scanProtectedSpans } from './protected-spans.js'
import type { ConfigSchema, MorphismContext, MorphismDefinition, MorphismResult, Patch } from './types.js'

export const CHINESE_NUMERALS_ID = 'chinese-numerals'

export interface ChineseNumeralsConfig {
  readonly catalogueRef?: string
  readonly preselect?: boolean
}

export const CHINESE_NUMERALS_SCHEMA: ConfigSchema = {
  fields: [
    {
      key: 'preselect',
      type: 'boolean',
      label: 'Preselect by default',
      description: 'Treat matched Chinese numeral conversions as active on the happy path.',
      default: true,
    },
  ],
}

const SERIAL_DIGITS: Readonly<Record<string, string>> = {
  零: '0', 〇: '0', 一: '1', 二: '2', 三: '3', 四: '4', 五: '5', 六: '6', 七: '7', 八: '8', 九: '9',
}

const DIGIT_VALUES: Readonly<Record<string, bigint>> = {
  一: 1n, 二: 2n, 两: 2n, 三: 3n, 四: 4n, 五: 5n, 六: 6n, 七: 7n, 八: 8n, 九: 9n,
}

const NUMERAL_CHAR = /^[零〇一二两三四五六七八九十百千万亿]$/u
const ASCII_DIGIT_RE = /^[0-9]$/
const ASCII_INT_HEAD_RE = /^(?:0|[1-9][0-9]*)$/
const ASCII_RUN_RE = /^[0-9]+$/
const SERIAL_RUN_RE = /^[零〇一二三四五六七八九]+$/u
const LEADING_ZERO_PAIR_RE = /^[零〇][一二三四五六七八九]$/u
const DECADE_PAIR_RE = /^[一二三四五六七八九][零〇]$/u
const DECADE_SUFFIX_RE = /^(?:后|年代|年)/u
const ASCII_IDENT_CHAR = /^[A-Za-z0-9_]$/
const CLAUSE_BREAK = /[，。！？；：、,.!?;:\r\n\ufffc]/u
const TIME_OF_DAY_MARKER = /(?:上午|下午|中午|晚上|早上|清晨|凌晨|夜里|半夜|傍晚|今晚|明早|明晚)/u
const CLOCK_SUFFIX_RE = /^(?:分(?!之)|钟|整|半|刻)/u
const VERSION_PREFIX_RE = /(?<![A-Za-z0-9_])[vV]$/
const DECIMAL_UNIT_SUFFIX_RE = /^(?:[%％‰]|倍|万|亿|秒|毫秒|微秒|元|块|米|厘米|毫米|千米|公里|克|千克|公斤|斤|吨|升|毫升|度|摄氏度|瓦|千瓦|伏|安|赫兹|[A-Za-z])/u
const APPROX_SUFFIX_RE = /^(?:几|来[个位名条项块元天年岁次份米斤])/u
const LUNAR_PREFIX_RE = /(?:正月|腊月|冬月|农历|阴历|初|大年)$/u
const NOVEMBER_SUFFIX_RE = /^(?:假期|长假|黄金周|期间|国庆|小长假)/u
const CONGRESS_RE = /^(?:十八|十九|二十)$/u
const CONGRESS_EXCLUDE_SUFFIX_RE = /^大(?![学道类洲])/u
const TWELVE_IDIOM_SUFFIX_RE = /^分(?!(?:钟|秒|之))/u
const ASPECT_RATIOS = new Set(['1:1', '2:1', '3:2', '4:3', '5:4', '16:9', '16:10', '21:9', '32:9'])
const SPOKEN_RATIO_RE = /^([一二三四五六七八九十0-9]{1,3})[ \t　]*比[ \t　]*([一二三四五六七八九十0-9]{1,3})/u
const COMPARISON_SUFFIX_RE = /^(?:个|更|(?:还要?|要)?(?:大(?!小)|小|多|少|高|低|长|短|快|慢|好|差|强|弱|贵|便宜))/u

const PROTECTED_PHRASES: readonly string[] = [
  '三三两两', '七上八下', '一五一十', '九九八十一', '三七二十一', '十有八九', '八九不离十',
  '乱七八糟', '七零八落', '十二生肖', '十二星座', '十二时辰', '十二平均律', '二十四节气',
  '二十四史', '二十四孝', '二十四桥', '三十六计', '三十六行', '三百六十行', '七十二变',
  '七十二行', '十八般武艺', '十八罗汉', '十八层地狱', '十万火急', '十万八千里', '十万大山',
  '百万富翁', '百万雄师', '大千世界', '三千世界', '三千烦恼丝', '弱水三千', '飞流直下三千尺',
  '八千里路', '九万里', '万里长城', '八百里加急', '杀敌一千', '自损八百', '退一万步',
  '一万个放心', '一万个不', '九一八', '一二八', '一二九',
]

function isZeroChar(ch: string | undefined): boolean {
  return ch === '零' || ch === '〇'
}

function splitZeroPrefix(segment: string): { readonly hasZero: boolean; readonly rest: string } | undefined {
  if (!segment) return undefined
  if (isZeroChar(segment[0])) {
    if (segment.length === 1 || isZeroChar(segment[1])) return undefined
    return { hasZero: true, rest: segment.slice(1) }
  }
  return { hasZero: false, rest: segment }
}

/**
 * Parse a 1..9999 myriad section with no `万`/`亿`, no leading/trailing `零`,
 * and strict zero bridging between non-adjacent places.
 */
function parseSection(span: string, allowBareTen: boolean): bigint | undefined {
  if (!span) return undefined
  let i = 0
  let lastRank = 4
  let pendingZero = false
  let value = 0n

  while (i < span.length) {
    const ch = span[i]
    if (isZeroChar(ch)) {
      if (i === 0 || pendingZero) return undefined
      pendingZero = true
      i++
      continue
    }

    if (ch === '十') {
      if (!allowBareTen || lastRank !== 4 || pendingZero) return undefined
      value += 10n
      lastRank = 1
      i++
      continue
    }

    if (ch === '千' || ch === '百') return undefined

    const digit = DIGIT_VALUES[ch]
    if (digit === undefined) return undefined
    const next = span[i + 1]

    if (next === '千' || next === '百' || next === '十') {
      if (ch === '两' && next === '十') return undefined
      const rank = next === '千' ? 3 : next === '百' ? 2 : 1
      const mult = next === '千' ? 1000n : next === '百' ? 100n : 10n
      if (rank >= lastRank) return undefined
      if (lastRank !== 4) {
        const gap = lastRank - rank
        if (gap > 1 && !pendingZero) return undefined
        if (gap === 1 && pendingZero) return undefined
      }
      value += digit * mult
      lastRank = rank
      pendingZero = false
      i += 2
      continue
    }

    if (ch === '两' || i + 1 !== span.length || lastRank === 0) return undefined
    if (lastRank !== 4) {
      if (lastRank > 1 && !pendingZero) return undefined
      if (lastRank === 1 && pendingZero) return undefined
    }
    value += digit
    lastRank = 0
    pendingZero = false
    i++
  }

  if (pendingZero || value === 0n) return undefined
  return value
}

function checkCrossSectionZero(prevSection: bigint, nextSection: bigint, hasZero: boolean): boolean {
  if (nextSection < 1000n) return hasZero
  return prevSection % 10n === 0n ? true : !hasZero
}

/**
 * Parse an unambiguous standard Chinese integer using `BigInt`.
 * Rejects bare `亿`/`万`/`百`/`千`, colloquial omissions (`一百二`, `三万五`),
 * adjacent-digit clusters (`二三十`, `十四五`), and invalid zero placements.
 */
function parseStrictChineseInteger(span: string): bigint | undefined {
  if (!span) return undefined
  if (span === '零' || span === '〇') return 0n

  const yiIdx = span.indexOf('亿')
  const wanIdx = span.indexOf('万')
  if (yiIdx >= 0 && span.indexOf('亿', yiIdx + 1) >= 0) return undefined
  if (wanIdx >= 0 && span.indexOf('万', wanIdx + 1) >= 0) return undefined
  if (yiIdx >= 0 && wanIdx >= 0 && wanIdx < yiIdx) return undefined

  if (yiIdx >= 0) {
    const yiVal = parseSection(span.slice(0, yiIdx), true)
    if (yiVal === undefined) return undefined
    if (wanIdx >= 0) {
      const wanPart = splitZeroPrefix(span.slice(yiIdx + 1, wanIdx))
      if (!wanPart) return undefined
      const wanVal = parseSection(wanPart.rest, false)
      if (wanVal === undefined || !checkCrossSectionZero(yiVal, wanVal, wanPart.hasZero)) return undefined
      const unitRaw = span.slice(wanIdx + 1)
      if (!unitRaw) return yiVal * 100000000n + wanVal * 10000n
      const unitPart = splitZeroPrefix(unitRaw)
      if (!unitPart) return undefined
      const unitVal = parseSection(unitPart.rest, false)
      if (unitVal === undefined || !checkCrossSectionZero(wanVal, unitVal, unitPart.hasZero)) return undefined
      return yiVal * 100000000n + wanVal * 10000n + unitVal
    }
    const afterYi = span.slice(yiIdx + 1)
    if (!afterYi) return yiVal * 100000000n
    const unitPart = splitZeroPrefix(afterYi)
    if (!unitPart || !unitPart.hasZero) return undefined
    const unitVal = parseSection(unitPart.rest, false)
    if (unitVal === undefined) return undefined
    return yiVal * 100000000n + unitVal
  }

  if (wanIdx >= 0) {
    const wanVal = parseSection(span.slice(0, wanIdx), true)
    if (wanVal === undefined) return undefined
    const unitRaw = span.slice(wanIdx + 1)
    if (!unitRaw) return wanVal * 10000n
    const unitPart = splitZeroPrefix(unitRaw)
    if (!unitPart) return undefined
    const unitVal = parseSection(unitPart.rest, false)
    if (unitVal === undefined || !checkCrossSectionZero(wanVal, unitVal, unitPart.hasZero)) return undefined
    return wanVal * 10000n + unitVal
  }

  return parseSection(span, true)
}

function parseSerialDigitRun(span: string): string | undefined {
  if (!SERIAL_RUN_RE.test(span)) return undefined
  let out = ''
  for (const ch of span) out += SERIAL_DIGITS[ch]
  return out
}

function parseDecimalIntegerHead(intPart: string): bigint | undefined {
  if (!intPart) return undefined
  if (intPart === '两') return 2n
  if (ASCII_INT_HEAD_RE.test(intPart)) return BigInt(intPart)
  return parseStrictChineseInteger(intPart)
}

function isNumeralChar(ch: string): boolean {
  return NUMERAL_CHAR.test(ch) || ASCII_DIGIT_RE.test(ch)
}

function scanAspectRatio(text: string, start: number): { end: number; value: string } | undefined {
  const match = SPOKEN_RATIO_RE.exec(text.slice(start))
  if (!match) return undefined
  const end = start + match[0].length
  const prev = text[start - 1] ?? ''
  const next = text[end] ?? ''
  // Don't pull a ratio out of a longer number, an identifier or a comparison.
  if (NUMERAL_CHAR.test(prev) || NUMERAL_CHAR.test(next)) return undefined
  if (ASCII_IDENT_CHAR.test(prev) || ASCII_IDENT_CHAR.test(next)) return undefined
  const before = text.slice(0, start).trimEnd()
  const after = text.slice(end).trimStart()
  if (/[第周点.]/u.test(prev) || /^(?:点|\.\d)/u.test(after) || COMPARISON_SUFFIX_RE.test(after)) return undefined
  if (before.endsWith('比') && isNumeralChar(before.slice(0, -1).trimEnd().at(-1) ?? '')) return undefined
  if (after.startsWith('比') && isNumeralChar(after.slice(1).trimStart().charAt(0))) return undefined

  const left = parseDecimalIntegerHead(match[1])
  const right = parseDecimalIntegerHead(match[2])
  if (left === undefined || right === undefined) return undefined
  const value = `${left}:${right}`
  if (!ASPECT_RATIOS.has(value) && !ASPECT_RATIOS.has(`${right}:${left}`)) return undefined
  return { end, value }
}

function parseFracPart(part: string): string | undefined {
  if (ASCII_RUN_RE.test(part)) return part
  return parseSerialDigitRun(part)
}

function parseDecimal(intPart: string, fracParts: readonly string[]): string | undefined {
  if (!fracParts.length) return undefined
  const intVal = parseDecimalIntegerHead(intPart)
  if (intVal === undefined) return undefined
  const fracValues: string[] = []
  for (const part of fracParts) {
    const digits = parseFracPart(part)
    if (digits === undefined) return undefined
    fracValues.push(digits)
  }
  return `${intVal}.${fracValues.join('.')}`
}

function splitDecimalExpression(body: string): { readonly intPart: string; readonly fracParts: readonly string[] } | undefined {
  const parts = body.split(/[点.]/u)
  if (parts.length < 2) return undefined
  return { intPart: parts[0], fracParts: parts.slice(1) }
}

/**
 * Normalize an unambiguous Chinese or mixed Arabic-Chinese numeral expression into its
 * canonical Arabic value string for equivalence checks (e.g. `九万 -> '90000'`,
 * `三点五 -> '3.5'`, `0点05 -> '0.05'`, `1.8点0 -> '1.8.0'`, `百分之5 -> '5%'`,
 * `百分之零点零五 -> '0.05%'`, `千分之十 -> '10‰'`, `四比三 -> '4:3'`, `零三 -> '03'`, `两 -> '2'`).
 * Returns `undefined` for ambiguous or colloquial forms such as `一百二`, `三万五`,
 * `百分之百`, or leading-zero multi-digit ASCII heads (`00点30`).
 */
export function normalizeChineseNumeral(raw: string): string | undefined {
  if (!raw) return undefined
  if (raw.includes('比')) {
    const ratio = scanAspectRatio(raw, 0)
    return ratio?.end === raw.length ? ratio.value : undefined
  }
  let suffix = ''
  let body = raw
  if (body.startsWith('百分之')) {
    suffix = '%'
    body = body.slice(3)
  } else if (body.startsWith('千分之')) {
    suffix = '‰'
    body = body.slice(3)
  }
  if (!body) return undefined

  if (body.includes('点') || body.includes('.')) {
    const split = splitDecimalExpression(body)
    if (!split) return undefined
    const decimal = parseDecimal(split.intPart, split.fracParts)
    return decimal === undefined ? undefined : decimal + suffix
  }

  if (body === '两') return '2' + suffix
  if (suffix && ASCII_INT_HEAD_RE.test(body)) return body + suffix
  if (body.length >= 2 && SERIAL_RUN_RE.test(body)) {
    const serial = parseSerialDigitRun(body)
    return serial === undefined ? undefined : serial + suffix
  }

  const intVal = parseStrictChineseInteger(body)
  return intVal === undefined ? undefined : String(intVal) + suffix
}

function scanProtectedPhrases(text: string): readonly (readonly [number, number])[] {
  const spans: [number, number][] = []
  for (const phrase of PROTECTED_PHRASES) {
    let idx = text.indexOf(phrase)
    while (idx >= 0) {
      spans.push([idx, idx + phrase.length])
      idx = text.indexOf(phrase, idx + 1)
    }
  }
  return spans
}

function overlapsAny(spans: readonly (readonly [number, number])[], start: number, end: number): boolean {
  for (const [s, e] of spans) {
    if (s < end && start < e) return true
  }
  return false
}

function isClockTimeExpression(text: string, start: number, end: number, intPart: string, fracParts: readonly string[]): boolean {
  if (fracParts.length !== 1) return false
  const frac = fracParts[0]
  if (intPart === '两' && frac.length >= 2) return true
  const intVal = parseDecimalIntegerHead(intPart)
  if (intVal === undefined || intVal < 0n || intVal > 24n) return false
  const leftClause = text.slice(Math.max(0, start - 16), start).split(CLAUSE_BREAK).at(-1) ?? ''
  const rightTail = text.slice(end, Math.min(text.length, end + 8))
  if (frac.length === 1) {
    return TIME_OF_DAY_MARKER.test(leftClause) || CLOCK_SUFFIX_RE.test(rightTail)
  }
  if (frac.length !== 2) return false
  const fracDigits = parseFracPart(frac)
  if (fracDigits === undefined) return false
  const minutes = Number(fracDigits)
  if (minutes < 0 || minutes > 59) return false
  if (ASCII_RUN_RE.test(frac) && intVal >= 1n) {
    const leftPrefix = text.slice(Math.max(0, start - 2), start)
    return !(VERSION_PREFIX_RE.test(leftPrefix) || DECIMAL_UNIT_SUFFIX_RE.test(rightTail))
  }
  return TIME_OF_DAY_MARKER.test(leftClause) || CLOCK_SUFFIX_RE.test(rightTail)
}

function passesContextGuards(text: string, start: number, end: number, body: string, isDecimal: boolean): boolean {
  const prev = start > 0 ? text[start - 1] : ''
  const next = end < text.length ? text[end] : ''
  if (isDecimal) {
    if (prev === '_' || next === '_') return false
  } else if (prev && next && ASCII_IDENT_CHAR.test(prev) && ASCII_IDENT_CHAR.test(next)) {
    return false
  }

  const left = text.slice(Math.max(0, start - 8), start)
  const right = text.slice(end, Math.min(text.length, end + 12))

  if (body === '十二' && TWELVE_IDIOM_SUFFIX_RE.test(right)) return false
  if (APPROX_SUFFIX_RE.test(right)) return false
  if (LUNAR_PREFIX_RE.test(left)) return false
  if (body === '三十' && prev === '年' && !/^[年岁]/u.test(right)) return false
  if (body === '十一' && (prev === '双' || NOVEMBER_SUFFIX_RE.test(right))) return false
  if (CONGRESS_RE.test(body) && CONGRESS_EXCLUDE_SUFFIX_RE.test(right)) return false
  return true
}

function scanDecimalTail(text: string, pos: number): { readonly fracParts: string[]; readonly end: number } {
  const fracParts: string[] = []
  let cursor = pos
  while (cursor + 1 < text.length && (text[cursor] === '点' || text[cursor] === '.')) {
    const first = text[cursor + 1]
    let end = cursor + 1
    if (SERIAL_DIGITS[first] !== undefined) {
      while (end < text.length && SERIAL_DIGITS[text[end]] !== undefined) end++
    } else if (ASCII_DIGIT_RE.test(first)) {
      while (end < text.length && ASCII_DIGIT_RE.test(text[end])) end++
    } else {
      break
    }
    fracParts.push(text.slice(cursor + 1, end))
    cursor = end
  }
  return { fracParts, end: cursor }
}

function hasTrailingMeasureLiang(body: string, fracParts: readonly string[]): boolean {
  return body.length >= 2 && body.endsWith('两') && fracParts.length === 0
}

export interface MatchChineseNumeralsOptions {
  readonly preselect?: boolean
}

export function matchChineseNumerals(
  text: string,
  options?: MatchChineseNumeralsOptions,
): Patch[] {
  if (!text) return []
  const protectedSpans = scanProtectedSpans(text)
  const phraseSpans = scanProtectedPhrases(text)
  const preselect = options?.preselect ?? true
  const patches: Patch[] = []

  let i = 0
  while (i < text.length) {
    const skipTo = protectedEndAt(protectedSpans, i)
    if (skipTo >= 0) { i = skipTo; continue }

    let prefix = ''
    let bodyStart = i
    if (text.startsWith('百分之', i) || text.startsWith('千分之', i)) {
      const next = text[i + 3]
      if (next && isNumeralChar(next)) {
        prefix = text.slice(i, i + 3)
        bodyStart = i + 3
      }
    }

    const headChar = text[bodyStart]
    const isAsciiHead = !!headChar && ASCII_DIGIT_RE.test(headChar)
    if (!prefix && !NUMERAL_CHAR.test(text[i]) && !isAsciiHead) { i++; continue }

    let rawEnd = bodyStart
    if (isAsciiHead) {
      while (rawEnd < text.length && ASCII_DIGIT_RE.test(text[rawEnd])) rawEnd++
    } else {
      while (rawEnd < text.length && NUMERAL_CHAR.test(text[rawEnd])) rawEnd++
    }
    const decimalTail = scanDecimalTail(text, rawEnd)
    const ratio = !prefix && decimalTail.end === rawEnd ? scanAspectRatio(text, i) : undefined
    const clusterEnd = ratio?.end ?? decimalTail.end

    if (protectedEndAt(protectedSpans, rawEnd - 1) >= 0 || (clusterEnd > rawEnd && protectedEndAt(protectedSpans, clusterEnd - 1) >= 0)) {
      i = clusterEnd
      continue
    }

    let body = text.slice(bodyStart, rawEnd)
    let exprEnd = clusterEnd
    if (!isAsciiHead && hasTrailingMeasureLiang(body, decimalTail.fracParts)) {
      body = body.slice(0, -1)
      exprEnd = rawEnd - 1
    }

    const rawSpan = text.slice(i, exprEnd)
    if (overlapsAny(phraseSpans, i, exprEnd)) {
      i = clusterEnd
      continue
    }

    const isDecimal = decimalTail.fracParts.length > 0
    let replacement: string | undefined
    if (ratio) {
      replacement = ratio.value
    } else if (isDecimal) {
      if (!prefix && isClockTimeExpression(text, i, exprEnd, body, decimalTail.fracParts)) {
        i = clusterEnd
        continue
      }
      const decimal = parseDecimal(body, decimalTail.fracParts)
      if (decimal !== undefined) {
        replacement = prefix === '百分之' ? `${decimal}%` : prefix === '千分之' ? `${decimal}‰` : decimal
      }
    } else if (prefix) {
      const intVal = parseDecimalIntegerHead(body)
      if (intVal !== undefined) {
        replacement = prefix === '百分之' ? `${intVal}%` : `${intVal}‰`
      }
    } else if (!isAsciiHead && body.length >= 2) {
      if (SERIAL_RUN_RE.test(body)) {
        if (body.length >= 3) {
          replacement = parseSerialDigitRun(body)
        } else if (LEADING_ZERO_PAIR_RE.test(body)) {
          replacement = parseSerialDigitRun(body)
        } else if (DECADE_PAIR_RE.test(body) && DECADE_SUFFIX_RE.test(text.slice(exprEnd, exprEnd + 3))) {
          replacement = parseSerialDigitRun(body)
        }
      } else {
        const intVal = parseStrictChineseInteger(body)
        if (intVal !== undefined) replacement = String(intVal)
      }
    }

    if (replacement !== undefined && replacement !== rawSpan && passesContextGuards(text, i, exprEnd, body, isDecimal)) {
      patches.push({
        start: i,
        end: exprEnd,
        to: replacement,
        preselect,
        meta: { source: CHINESE_NUMERALS_ID, ruleKey: rawSpan },
      })
    }

    i = clusterEnd
  }

  return patches
}

interface ProtectedRangeProvider {
  protectedRanges(text: string): readonly { start: number; end: number }[]
}

function hasProtectedRanges(value: unknown): value is ProtectedRangeProvider {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    && typeof (value as { protectedRanges?: unknown }).protectedRanges === 'function'
}

export function chineseNumeralsMorphism(
  text: string,
  config?: ChineseNumeralsConfig,
  ctx?: MorphismContext,
): MorphismResult {
  const patches = matchChineseNumerals(text, { preselect: config?.preselect ?? true })
  if (!patches.length) return { patches }
  const view = ctx?.resolveRef?.('acronyms', config?.catalogueRef ?? 'active')
  if (!hasProtectedRanges(view)) return { patches }

  const ranges = view.protectedRanges(text)
  let i = 0
  const unprotected = patches.filter(({ start, end }) => {
    while (i < ranges.length && ranges[i].end <= start) i++
    return i === ranges.length || ranges[i].start >= end
  })
  return { patches: unprotected }
}

export function createChineseNumeralsDefinition(): MorphismDefinition<ChineseNumeralsConfig> {
  return {
    id: CHINESE_NUMERALS_ID,
    label: 'Chinese numerals',
    description: 'Convert Chinese integers, digit sequences, decimals, percentages and common aspect ratios locally.',
    role: 'rewrite',
    execution: 'local-deterministic',
    schema: CHINESE_NUMERALS_SCHEMA,
    defaultConfig: { preselect: true },
    run: chineseNumeralsMorphism,
  }
}
