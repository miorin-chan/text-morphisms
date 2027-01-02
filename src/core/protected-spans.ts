/**
 * Shared protected-span scanner for deterministic local text-rewriting morphisms.
 * Skips fenced code blocks, inline backtick spans, URLs, and leading-sigil paths.
 */

const CJK_DELIMITERS = '，。！？；：、（）《》〈〉「」『』“”‘’【】〔〕〖〗［］｛｝'
const BOUNDARY_PUNCT = new RegExp(`[\\s${CJK_DELIMITERS}\\[\\]()\\ufffc]`, 'u')
const URL_TOKEN = new RegExp(`^(?:https?|file):\\/\\/[^\\s${CJK_DELIMITERS}\\[\\]()\\ufffc]+`, 'iu')
const PATH_TOKEN = new RegExp(`^[/\\\\@][^\\s${CJK_DELIMITERS}\\[\\]()\\ufffc]+`, 'u')

export function scanProtectedSpans(text: string): readonly (readonly [number, number])[] {
  const spans: [number, number][] = []
  let i = 0
  while (i < text.length) {
    const rest = text.slice(i)
    if (i === 0 || text[i - 1] === '\n') {
      const fence = /^ {0,3}(`{3,}|~{3,})/.exec(rest)
      if (fence) {
        const closeRe = new RegExp(`^ {0,3}${fence[1][0]}{${fence[1].length},}[ \\t]*$`)
        let cursor = text.indexOf('\n', i)
        if (cursor < 0) { spans.push([i, text.length]); break }
        cursor++
        while (cursor < text.length) {
          const end = text.indexOf('\n', cursor)
          const line = text.slice(cursor, end < 0 ? text.length : end).replace(/\r$/, '')
          cursor = end < 0 ? text.length : end + 1
          if (closeRe.test(line)) break
        }
        spans.push([i, cursor])
        i = cursor
        continue
      }
    }
    if (text[i] === '`') {
      let ticks = 0
      while (text[i + ticks] === '`') ticks++
      const opener = '`'.repeat(ticks)
      let search = i + ticks
      let close = -1
      while ((search = text.indexOf(opener, search)) >= 0) {
        if (text[search - 1] !== '`' && text[search + ticks] !== '`' && !/\n\s*\n/.test(text.slice(i + ticks, search))) {
          close = search + ticks
          break
        }
        search++
      }
      if (close > 0) { spans.push([i, close]); i = close; continue }
      i += ticks
      continue
    }
    const url = URL_TOKEN.exec(rest)
    if (url) { spans.push([i, i + url[0].length]); i += url[0].length; continue }
    if ((text[i] === '/' || text[i] === '\\' || text[i] === '@') && (i === 0 || BOUNDARY_PUNCT.test(text[i - 1]))) {
      const path = PATH_TOKEN.exec(rest)
      if (path) { spans.push([i, i + path[0].length]); i += path[0].length; continue }
    }
    i++
  }
  return spans
}

export function protectedEndAt(spans: readonly (readonly [number, number])[], pos: number): number {
  for (const [start, end] of spans) {
    if (pos < start) return -1
    if (pos < end) return end
  }
  return -1
}
