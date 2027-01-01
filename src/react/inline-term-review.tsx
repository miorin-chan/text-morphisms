import * as React from 'react'
import { validateSpans } from '../core/pipeline.js'

interface TermChange { readonly start: number; readonly end: number; readonly to: string }

export interface InlineTermReviewProps<T extends TermChange> {
  readonly text: string
  /** Ordered, disjoint UTF-16 ranges in the unchanged text. */
  readonly items: readonly T[]
  readonly isSelected: (item: T) => boolean
  readonly onToggle: (item: T, selected: boolean) => void
  readonly previousLabel: string
  readonly nextLabel: string
  readonly source?: (item: T) => string
  readonly renderContext?: (text: string) => React.ReactNode
  readonly disabled?: boolean
  readonly autoFocus?: boolean
  readonly children?: (current: T) => React.ReactNode
}

/** One pass over the draft. The caller owns the selection, dismissal and write transaction. */
export function InlineTermReview<T extends TermChange>({ text, items, isSelected, onToggle, previousLabel, nextLabel,
  source, renderContext = value => value, disabled = false, autoFocus = false, children }: InlineTermReviewProps<T>) {
  const [cursor, setCursor] = React.useState(0)
  const passage = React.useRef<HTMLDivElement>(null)
  const index = Math.min(cursor, items.length - 1)
  const current = items[index]
  const multiple = items.length > 1
  const focusRequested = React.useRef(autoFocus)
  const count = React.useRef(items.length)
  const activeButton = React.useRef<HTMLButtonElement>(null)
  const spans = React.useMemo(() => validateSpans(text, items), [text, items])

  // Let an enclosing dialog capture its opener before moving focus into the passage.
  React.useEffect(() => {
    const box = passage.current
    const button = activeButton.current
    if (!box || !button) return
    // Dismissing the current occurrence leaves its successor ready for the keyboard.
    if (focusRequested.current || items.length < count.current) button.focus({ preventScroll: true })
    count.current = items.length
    focusRequested.current = false
    const rect = button.getBoundingClientRect(), view = box.getBoundingClientRect()
    if (rect.top < view.top || rect.bottom > view.bottom) box.scrollTop += rect.top - view.top - (view.height - rect.height) / 2
  }, [current, items.length])

  if (!spans.ok) throw new RangeError(spans.errors[0].message)
  if (!current) return null

  function move(delta: number) {
    if (!multiple || disabled) return
    focusRequested.current = true
    setCursor((index + delta + items.length) % items.length)
  }

  function navigate(event: React.KeyboardEvent<HTMLButtonElement>, item: T) {
    if (event.nativeEvent.isComposing || event.keyCode === 229 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    switch (event.key) {
      case 'Enter': case ' ':
        event.preventDefault()
        if (!disabled && !event.repeat) onToggle(item, !isSelected(item))
        break
      case 'ArrowUp': case 'ArrowLeft': event.preventDefault(); move(-1); break
      case 'ArrowDown': case 'ArrowRight': event.preventDefault(); move(1); break
    }
  }

  return <div className="tm-terms">
    <div className="tm-terms-text" ref={passage} dir="auto">
      {items.map((item, i) => {
        const from = text.slice(item.start, item.end)
        const selected = isSelected(item)
        const active = i === index
        return <React.Fragment key={item.start}>
          {renderContext(text.slice(i ? items[i - 1].end : 0, item.start))}
          <button type="button" ref={active ? activeButton : undefined} data-term-start={item.start}
            aria-pressed={selected} aria-label={`${from} → ${item.to}`}
            aria-current={multiple && active ? true : undefined} tabIndex={active ? 0 : -1} disabled={disabled}
            onFocus={() => setCursor(i)} onKeyDown={event => navigate(event, item)}
            onClick={event => {
              // WebKit does not focus buttons on pointer clicks. Keep arrow navigation at the clicked word.
              event.currentTarget.focus({ preventScroll: true })
              onToggle(item, !selected)
            }}>
            <bdi>{from}</bdi><span aria-hidden="true" className="tm-gap">→</span><bdi>{item.to}</bdi>
          </button>
        </React.Fragment>
      })}
      {renderContext(text.slice(items[items.length - 1].end))}
    </div>
    <div className="tm-terms-bar">
      {multiple && <div className="tm-terms-nav" dir="ltr">
        <button type="button" data-term-nav="prev" aria-label={previousLabel} title={previousLabel} disabled={disabled} onClick={() => move(-1)}>
          <Chevron back />
        </button>
        <span aria-live="polite">{index + 1} / {items.length}</span>
        <button type="button" data-term-nav="next" aria-label={nextLabel} title={nextLabel} disabled={disabled} onClick={() => move(1)}>
          <Chevron />
        </button>
      </div>}
      {source && <span className="tm-terms-source">{source(current)}</span>}
      {children?.(current)}
    </div>
  </div>
}

function Chevron({ back }: { back?: boolean }) {
  return <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={back ? "M10 3.5 5.5 8 10 12.5" : "M6 3.5 10.5 8 6 12.5"} />
  </svg>
}

/** Append to a host style sheet. The editor can override the --tm-* colour and size variables. */
export const INLINE_TERM_REVIEW_CSS = `
.tm-terms {min-width:0;color:inherit;line-height:1.55}
.tm-terms-text {white-space:pre-wrap;overflow-wrap:anywhere;line-break:strict;text-wrap:balance;max-height:var(--tm-max-height,20rem);overflow:auto;overscroll-behavior:contain;padding:4px;line-height:2.05}
.tm-terms button[data-term-start], .tm-terms button[data-term-nav] {appearance:none;vertical-align:baseline;border:0;box-shadow:none;font:inherit;color:inherit;margin:0;background:transparent;cursor:pointer;min-width:0;min-height:0;height:auto}
.tm-terms button[data-term-start] {display:inline-block;max-width:100%;padding:0 1px 1px;line-height:1.52;white-space:pre-wrap;text-align:start;overflow-wrap:anywhere;border-radius:5px}
.tm-terms button[data-term-start] bdi {border-radius:4px;box-decoration-break:clone;-webkit-box-decoration-break:clone;padding:1px 3px}
.tm-terms [data-term-start] .tm-gap {color:var(--tm-muted,GrayText);padding:0 2px;font-size:.85em}
.tm-terms [aria-pressed=true][data-term-start] bdi:first-child {color:color-mix(in srgb,var(--tm-removed,#ae3c50) 65%,currentColor);background:var(--tm-removed-bg,#ad243415);text-decoration:line-through}
.tm-terms [aria-pressed=true][data-term-start] bdi:last-child {color:color-mix(in srgb,var(--tm-added,#00754b) 65%,currentColor);background:var(--tm-added-bg,#0d99421c);font-weight:600}
.tm-terms [aria-pressed=false][data-term-start] bdi:first-child {font-weight:550;text-decoration:underline dotted;text-underline-offset:3px;text-decoration-color:var(--tm-muted,GrayText)}
.tm-terms [aria-pressed=false][data-term-start] bdi:last-child {color:var(--tm-muted,GrayText)}
.tm-terms [data-term-start][aria-current=true] {box-shadow:0 1.5px var(--tm-accent,Highlight)}
.tm-terms-bar, .tm-terms-nav, .tm-terms button[data-term-nav] {display:flex;align-items:center;gap:4px}
.tm-terms-bar {flex-wrap:wrap;font-size:12px;line-height:18px;gap:4px 8px;color:var(--tm-muted,GrayText);margin-top:8px}
.tm-terms-nav {font-variant-numeric:tabular-nums;white-space:nowrap}
.tm-terms button[data-term-nav] {padding:5px;border-radius:6px;justify-content:center;align-self:center}
.tm-terms-source {overflow-wrap:anywhere}
.tm-terms button:is([data-term-start],[data-term-nav]):disabled {cursor:default;opacity:.55}
@media (hover:hover) { .tm-terms button:is([data-term-start],[data-term-nav]):enabled:hover {background:var(--tm-hover,#8882)} }
.tm-terms button:is([data-term-start],[data-term-nav]):focus-visible {box-shadow:none;outline:2px solid var(--tm-accent,Highlight);outline-offset:2px}
`
