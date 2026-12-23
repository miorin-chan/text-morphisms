/**
 * Word-level diff turning a full-text rewrite (`before -> after`) into minimal,
 * human-readable UTF-16 `Patch[]`.
 *
 * Follows the CJK + Latin word-segmentation, LCS alignment, narrowing, and
 * whitespace-bridging strategy proven in `@miorin/dsh-voice-dictation`.
 */

import type { Patch, PatchMeta } from './types.js'

type Segment =
  | { readonly kind: 'same'; readonly text: string }
  | { readonly kind: 'edit'; readonly before: string; readonly after: string }

type EditSegment = Extract<Segment, { kind: 'edit' }>

const WORD = /[\p{L}\p{N}]/u
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u
/** Bound the DP alignment table. A larger rewrite collapses cleanly into a single patch. */
const MAX_CELLS = 4_000_000

interface SegmenterLike {
  segment(input: string): Iterable<{ readonly segment: string }>
}

let segmenter: SegmenterLike | undefined

function words(text: string): string[] {
  if (!segmenter) {
    const intl = Intl as unknown as { Segmenter?: new (locale?: string, options?: { granularity: 'word' }) => SegmenterLike }
    if (intl.Segmenter) segmenter = new intl.Segmenter(undefined, { granularity: 'word' })
  }
  if (segmenter) {
    return Array.from(segmenter.segment(text), item => item.segment)
  }
  return text.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|[\p{L}\p{N}]+|\s+|./gsu) ?? []
}

function letters(text: string): number {
  return Array.from(text).filter(char => WORD.test(char)).length
}

/** Whether cutting between two characters would split a space-delimited word. */
function joined(left: string | undefined, right: string | undefined): boolean {
  return !!left && !!right && WORD.test(left) && WORD.test(right) && !UNSPACED.test(left) && !UNSPACED.test(right)
}

function same(text: string): Segment { return { kind: 'same', text } }
function edit(before: string, after: string): EditSegment { return { kind: 'edit', before, after } }

function align(a: readonly string[], b: readonly string[]): (readonly [number, number])[] {
  if (!a.length || !b.length || a.length * b.length > MAX_CELLS) return []
  const width = b.length + 1
  const table = new Uint32Array((a.length + 1) * width)
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      table[i * width + j] = a[i] === b[j]
        ? table[(i + 1) * width + j + 1] + 1
        : Math.max(table[(i + 1) * width + j], table[i * width + j + 1])
    }
  }
  const pairs: (readonly [number, number])[] = []
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    if (a[i] === b[j]) pairs.push([i++, j++])
    else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) i++
    else j++
  }
  return pairs
}

function narrow({ before, after }: EditSegment): Segment[] {
  if (before === after) return [same(before)]
  const a = Array.from(before)
  const b = Array.from(after)
  let head = 0
  while (head < a.length && head < b.length && a[head] === b[head]) head++
  let tail = 0
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++
  const left = a.slice(head, a.length - tail)
  const right = b.slice(head, b.length - tail)
  const changed = left.length ? left : right
  if (!head && !tail || left.length && right.length
    || joined(a[head - 1], changed[0]) || joined(changed.at(-1), a[a.length - tail])) {
    return [edit(before, after)]
  }
  return [
    ...head ? [same(a.slice(0, head).join(''))] : [],
    edit(left.join(''), right.join('')),
    ...tail ? [same(a.slice(a.length - tail).join(''))] : [],
  ]
}

const editSize = (item: EditSegment) => Math.max(letters(item.before), letters(item.after))

function bridges(gap: string, left: EditSegment, right: EditSegment): boolean {
  if (!gap.trim()) return true
  return Array.from(gap.trim()).length === 1 && letters(gap) === 1 && editSize(left) > 1 && editSize(right) > 1
}

function append(result: Segment[], next: Segment): Segment[] {
  const last = result.at(-1)
  if (next.kind === 'same') {
    if (!next.text) return result
    if (last?.kind === 'same') result[result.length - 1] = same(last.text + next.text)
    else result.push(next)
    return result
  }
  const previous = last?.kind === 'same' ? result.at(-2) : last
  const gap = last?.kind === 'same' ? last.text : ''
  if (previous?.kind === 'edit' && bridges(gap, previous, next)) {
    result.splice(result.length - (gap ? 2 : 1))
    result.push(edit(previous.before + gap + next.before, previous.after + gap + next.after))
  } else {
    result.push(next)
  }
  return result
}

function mergeSame(result: Segment[], item: Segment): Segment[] {
  if (item.kind === 'same' && !item.text) return result
  const last = result.at(-1)
  if (item.kind === 'same' && last?.kind === 'same') result[result.length - 1] = same(last.text + item.text)
  else result.push(item)
  return result
}

export interface DiffToPatchesOptions {
  /** Default `true`. */
  readonly preselect?: boolean
  /** Optional metadata cloned onto every generated patch. */
  readonly meta?: PatchMeta
  /** When `false`, skips edits where both `before` and `after` contain only whitespace. Default `true` (lossless). */
  readonly includeWhitespaceOnly?: boolean
}

export function diffToPatches(
  before: string,
  after: string,
  options?: DiffToPatchesOptions,
): readonly Patch[] {
  if (before === after) return []
  const a = words(before)
  const b = words(after)
  let head = 0
  while (head < a.length && head < b.length && a[head] === b[head]) head++
  let tail = 0
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++
  const left = a.slice(head, a.length - tail)
  const right = b.slice(head, b.length - tail)
  const raw: Segment[] = [same(a.slice(0, head).join(''))]
  let i = 0
  let j = 0
  for (const [x, y] of [...align(left, right), [left.length, right.length] as const]) {
    if (x > i || y > j) raw.push(edit(left.slice(i, x).join(''), right.slice(j, y).join('')))
    if (x < left.length) raw.push(same(left[x]))
    i = x + 1
    j = y + 1
  }
  raw.push(same(a.slice(a.length - tail).join('')))
  const segments = raw
    .reduce<Segment[]>(append, [])
    .flatMap(item => item.kind === 'edit' ? narrow(item) : [item])
    .reduce<Segment[]>(mergeSame, [])

  const includeWs = options?.includeWhitespaceOnly ?? true
  const preselect = options?.preselect ?? true
  const patches: Patch[] = []
  let cursor = 0
  for (const seg of segments) {
    if (seg.kind === 'same') {
      cursor += seg.text.length
      continue
    }
    const start = cursor
    const end = cursor + seg.before.length
    cursor = end
    if (seg.before === seg.after) continue
    const whitespaceOnly = !(seg.before + seg.after).trim()
    if (!includeWs && whitespaceOnly) continue
    const meta: PatchMeta | undefined = whitespaceOnly
      ? { ...options?.meta, detail: { ...options?.meta?.detail, whitespaceOnly: true } }
      : options?.meta
    patches.push({
      start,
      end,
      to: seg.after,
      preselect,
      ...(meta !== undefined ? { meta } : {}),
    })
  }
  return patches
}
