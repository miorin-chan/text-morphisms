import * as React from 'react'
import {
  setAllReviewItems,
  setReviewItemStep,
  toggleReviewItem,
} from '../core/review.js'
import type { ReviewEditItem, ReviewState } from '../core/types.js'
import {
  formatMessage,
  resolveMessages,
  type MorphismsLocale,
  type MorphismsMessages,
} from './messages.js'
import { useMorphismsPrimitives } from './primitives.js'

export interface RewriteReviewProps {
  readonly state: ReviewState
  readonly onChange: (next: ReviewState) => void
  readonly mode?: 'inline' | 'list' | 'both'
  readonly locale?: MorphismsLocale
  readonly messages?: Partial<MorphismsMessages>
  readonly className?: string
}

interface InlineSpan {
  readonly kind: 'plain' | 'edit' | 'suggestion' | 'annotation'
  readonly start: number
  readonly end: number
  readonly id?: string
}

function buildInlineSpans(state: ReviewState): readonly InlineSpan[] {
  const marked: InlineSpan[] = [
    ...state.edits.map(edit => ({ kind: 'edit' as const, start: edit.start, end: edit.end, id: edit.id })),
    ...state.suggestions
      .filter(s => !s.superseded && s.enabled)
      .map(s => ({ kind: 'suggestion' as const, start: s.start, end: s.end, id: s.id })),
    ...state.annotations.map(a => ({ kind: 'annotation' as const, start: a.start, end: a.end, id: a.id })),
  ].sort((a, b) => a.start - b.start || a.end - b.end)

  const spans: InlineSpan[] = []
  let cursor = 0
  for (const item of marked) {
    if (item.start < cursor) continue
    if (item.start > cursor) spans.push({ kind: 'plain', start: cursor, end: item.start })
    spans.push(item)
    cursor = item.end
  }
  if (cursor < state.finalOutput.length) {
    spans.push({ kind: 'plain', start: cursor, end: state.finalOutput.length })
  }
  return spans
}

function stepButtonLabel(edit: ReviewEditItem, stepIndex: number, messages: MorphismsMessages): string {
  if (stepIndex === 0) return messages.stepOriginal
  const snap = edit.steps[stepIndex]
  const base = formatMessage(messages.stepLabel, { step: stepIndex })
  return snap.nodeId ? `${base} · ${snap.nodeId}` : base
}

/**
 * Controlled unified rewrite review component built directly over `@miorin/text-morphisms/core`'s
 * headless review state machine. Zero model re-invocation on any toggle or step rollback.
 */
export function RewriteReview({
  state,
  onChange,
  mode = 'both',
  locale = 'en',
  messages: overrides,
  className,
}: RewriteReviewProps) {
  const { Badge, Button } = useMorphismsPrimitives()
  const messages = React.useMemo(() => resolveMessages(locale, overrides), [locale, overrides])
  const editsById = React.useMemo(() => new Map(state.edits.map(item => [item.id, item])), [state.edits])
  const suggestionsById = React.useMemo(() => new Map(state.suggestions.map(item => [item.id, item])), [state.suggestions])
  const annotationsById = React.useMemo(() => new Map(state.annotations.map(item => [item.id, item])), [state.annotations])
  const inlineSpans = React.useMemo(() => buildInlineSpans(state), [state])

  const hasItems = state.edits.length > 0 || state.suggestions.length > 0 || state.annotations.length > 0

  return (
    <div className={['tm-review', className].filter(Boolean).join(' ')}>
      {state.passageNotes.length > 0 && (
        <div className="tm-review-notes" role="region" aria-label={messages.annotationSection}>
          {state.passageNotes.map((note, idx) => (
            <div
              key={`${note.nodeId}-${idx}`}
              className={`tm-passage-note tm-passage-note--${note.meta.severity}`}
              role={note.meta.severity === 'warn' ? 'alert' : 'status'}
            >
              <Badge tone={note.meta.severity === 'warn' ? 'warn' : 'neutral'}>{note.nodeId}</Badge>
              <span>{note.meta.message}</span>
            </div>
          ))}
        </div>
      )}

      {!hasItems && <div className="tm-review-empty">{messages.noChanges}</div>}

      {(mode === 'inline' || mode === 'both') && hasItems && (
        <div className="tm-review-inline">
          {inlineSpans.map((span, idx) => {
            if (span.kind === 'plain') {
              return <React.Fragment key={`p-${idx}`}>{state.finalOutput.slice(span.start, span.end)}</React.Fragment>
            }
            if (span.kind === 'edit' && span.id) {
              const edit = editsById.get(span.id)!
              const selectedText = edit.steps[edit.activeStepIndex].text
              const reverted = edit.activeStepIndex === 0
              return (
                <button
                  key={edit.id}
                  type="button"
                  className="tm-review-edit"
                  data-review-item-id={edit.id}
                  data-step-index={String(edit.activeStepIndex)}
                  data-reverted={String(reverted)}
                  onClick={() => onChange(toggleReviewItem(state, edit.id))}
                >
                  {!reverted && edit.originalText && <del className="tm-review-del">{edit.originalText}</del>}
                  <span>{selectedText}</span>
                </button>
              )
            }
            if (span.kind === 'suggestion' && span.id) {
              const suggestion = suggestionsById.get(span.id)!
              return (
                <button
                  key={suggestion.id}
                  type="button"
                  className="tm-review-edit tm-review-suggestion"
                  data-review-item-id={suggestion.id}
                  onClick={() => onChange(toggleReviewItem(state, suggestion.id))}
                >
                  <del className="tm-review-del">{suggestion.from}</del>
                  <span>{suggestion.to}</span>
                </button>
              )
            }
            if (span.kind === 'annotation' && span.id) {
              const ann = annotationsById.get(span.id)!
              return (
                <mark
                  key={ann.id}
                  className="tm-review-annotation"
                  data-annotation-id={ann.id}
                  title={ann.advisories.map(a => a.message).join(' · ')}
                >
                  {ann.excerpt}
                </mark>
              )
            }
            return null
          })}
        </div>
      )}

      {(mode === 'list' || mode === 'both') && hasItems && (
        <div className="tm-review-list">
          {state.edits.length > 0 && (
            <div className="tm-review-toolbar">
              <strong>{messages.reviewTitle}</strong>
              <div className="tm-review-bulk">
                <Button size="sm" variant="primary" onClick={() => onChange(setAllReviewItems(state, true))}>
                  {messages.acceptAll}
                </Button>
                <Button size="sm" variant="secondary" onClick={() => onChange(setAllReviewItems(state, false))}>
                  {messages.restoreOriginal}
                </Button>
              </div>
            </div>
          )}

          {state.edits.map(edit => {
            const selected = edit.steps[edit.activeStepIndex]
            const reverted = edit.activeStepIndex === 0
            return (
              <div key={edit.id} className="tm-review-item" data-review-card-id={edit.id}>
                <div className="tm-review-item-head">
                  <span className="tm-review-pair">
                    <del className="tm-review-del">{edit.originalText}</del>
                    <span> → </span>
                    <strong>{selected.text}</strong>
                  </span>
                  <div className="tm-review-provenance">
                    {edit.provenance.map((prov, i) => (
                      <Badge key={`${prov.nodeId}-${i}`} tone="accent">
                        {prov.meta?.source ? `${prov.nodeId} · ${prov.meta.source}` : prov.nodeId}
                      </Badge>
                    ))}
                    <Button size="sm" variant="secondary" onClick={() => onChange(toggleReviewItem(state, edit.id))}>
                      {reverted ? messages.reapplyEdit : messages.revertToOriginal}
                    </Button>
                  </div>
                </div>

                {edit.steps.length > 2 && (
                  <div className="tm-review-steps" role="group" aria-label={edit.id}>
                    {edit.steps.map(step => (
                      <Button
                        key={step.stepIndex}
                        size="sm"
                        variant={step.stepIndex === edit.activeStepIndex ? 'primary' : 'ghost'}
                        aria-pressed={step.stepIndex === edit.activeStepIndex}
                        onClick={() => onChange(setReviewItemStep(state, edit.id, step.stepIndex))}
                      >
                        {stepButtonLabel(edit, step.stepIndex, messages)}: {step.text}
                      </Button>
                    ))}
                  </div>
                )}

                {edit.advisories.length > 0 && (
                  <div className="tm-review-advisories">
                    {edit.advisories.map((adv, i) => (
                      <Badge key={`${adv.code ?? i}-${adv.message}`} tone={adv.severity === 'warn' ? 'warn' : 'neutral'}>
                        {adv.message}
                      </Badge>
                    ))}
                  </div>
                )}
              </div>
            )
          })}

          {state.suggestions.length > 0 && (
            <div className="tm-review-suggestions">
              <h4>{messages.suggestionSection}</h4>
              {state.suggestions.map(suggestion => (
                <div
                  key={suggestion.id}
                  className="tm-review-item"
                  data-suggestion-id={suggestion.id}
                  data-superseded={String(suggestion.superseded)}
                >
                  <div className="tm-review-item-head">
                    <span className="tm-review-pair">
                      <span>{suggestion.from} → <strong>{suggestion.to}</strong></span>
                    </span>
                    <div className="tm-review-provenance">
                      <Badge tone="neutral">{suggestion.nodeId}</Badge>
                      {suggestion.superseded ? (
                        <Badge tone="muted">
                          {formatMessage(messages.suggestionSuperseded, { node: suggestion.supersededByNodeId ?? '' })}
                        </Badge>
                      ) : (
                        <Button
                          size="sm"
                          variant={suggestion.enabled ? 'primary' : 'secondary'}
                          aria-pressed={suggestion.enabled}
                          onClick={() => onChange(toggleReviewItem(state, suggestion.id))}
                        >
                          {suggestion.enabled ? messages.suggestionDisable : messages.suggestionEnable}
                        </Button>
                      )}
                    </div>
                  </div>
                  {suggestion.advisories.length > 0 && (
                    <div className="tm-review-advisories">
                      {suggestion.advisories.map((adv, i) => (
                        <Badge key={`${adv.code ?? i}-${adv.message}`} tone={adv.severity === 'warn' ? 'warn' : 'neutral'}>
                          {adv.message}
                        </Badge>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {state.annotations.length > 0 && (
            <div className="tm-review-annotations">
              <h4>{messages.annotationSection}</h4>
              {state.annotations.map(ann => (
                <div key={ann.id} className="tm-review-item" data-annotation-card-id={ann.id}>
                  <div className="tm-review-item-head">
                    <strong>{ann.excerpt}</strong>
                    <Badge tone="neutral">{ann.nodeId}</Badge>
                  </div>
                  <div className="tm-review-advisories">
                    {ann.advisories.map((adv, i) => (
                      <Badge key={`${adv.code ?? i}-${adv.message}`} tone={adv.severity === 'warn' ? 'warn' : 'neutral'}>
                        {adv.message}
                      </Badge>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
