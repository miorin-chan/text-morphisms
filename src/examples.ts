export interface Example {
  text: string
  pinned?: true
}

export interface EffectiveExample extends Example {
  source: 'workspace' | 'global'
}

export interface ExampleReferences {
  readonly pinned: readonly string[]
  search(text: string): readonly string[]
}

export const EXAMPLE_LIMIT = 500
export const EXAMPLE_LENGTH = 96
export const PINNED_LIMIT = 2
export const DYNAMIC_LIMIT = 3

const forbidden = /[\p{Cc}\p{Cs}\u2028\u2029]|<\|(?:im_start|im_end|endoftext)\|>/u

export function validExampleText(value: unknown): value is string {
  if (typeof value !== 'string' || forbidden.test(value)) return false
  const text = value.trim()
  return text.length > 0 && text.length <= EXAMPLE_LENGTH * 2 && [...text].length <= EXAMPLE_LENGTH
}

export function exampleKey(text: string) {
  return text.trim().normalize('NFC').replace(/ +/g, ' ')
}

// NFC can expand a single code point, e.g. the Devanagari letter QA.
export function validExampleKey(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= EXAMPLE_LENGTH * 8
    && !forbidden.test(value) && value === exampleKey(value)
}

// Preserve the order within each layer, including pins that have lost their slot.
export function mergeExamples(global: readonly Example[], workspace: readonly Example[],
  excluded: readonly string[]): EffectiveExample[] {
  const blocked = new Set(excluded.map(exampleKey))
  const result: EffectiveExample[] = []
  const seen = new Set<string>()
  for (const source of ['workspace', 'global'] as const) {
    for (const item of source === 'workspace' ? workspace : global) {
      const key = exampleKey(item.text)
      if (seen.has(key) || (source === 'global' && blocked.has(key))) continue
      result.push({ ...item, source })
      seen.add(key)
    }
  }
  return result
}

function bigrams(text: string) {
  const units = text.normalize('NFKC').toLowerCase().match(/\p{Script=Han}|[a-z0-9_]+|[\p{L}\p{N}]/gu) ?? []
  return new Set(units.slice(1).map((unit, i) => `${units[i]} ${unit}`))
}

function bestScore(candidate: Set<string>, segments: Set<string>[]) {
  let best = 0
  for (const segment of segments) {
    let common = 0
    for (const pair of candidate) if (segment.has(pair)) common++
    if (common >= 3) best = Math.max(best, 2 * common / (candidate.size + segment.size))
  }
  return best
}

export function exampleReferences(global: readonly Example[], workspace: readonly Example[],
  excluded: readonly string[]): ExampleReferences {
  const examples = mergeExamples(global, workspace, excluded)
  const pinned = examples.filter(e => e.pinned).slice(0, PINNED_LIMIT).map(e => e.text)
  const candidates = examples.filter(e => !e.pinned).map(({ text }) => ({ text, pairs: bigrams(text) }))
  return Object.freeze({
    pinned: Object.freeze(pinned),
    search(text: string) {
      const segments = text.split(/[。！？.!?\r\n\u2028\u2029]+/u).map(bigrams).filter(s => s.size >= 3)
      if (!segments.length) return []
      // Stable sort keeps workspace priority and the original save order on ties.
      return candidates.map(({ text, pairs }) => ({ text, score: bestScore(pairs, segments) }))
        .filter(item => item.score > 0.30)
        .sort((a, b) => b.score - a.score)
        .slice(0, DYNAMIC_LIMIT).map(item => item.text)
    },
  })
}
