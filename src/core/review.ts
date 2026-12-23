/**
 * Headless step-reversible review state machine built purely over `PipelineTrace`.
 */

import type {
  PatchAdvisory,
  PatchMeta,
  PipelineTrace,
  ReviewAnnotationItem,
  ReviewEditItem,
  ReviewInlineSpan,
  ReviewPassageNote,
  ReviewProvenance,
  ReviewState,
  ReviewSuggestionItem,
} from './types.js'

interface SameSpan {
  readonly kind: 'same'
  readonly origStart: number
  readonly origEnd: number
  curStart: number
  curEnd: number
  readonly text: string
}

interface SnapshotRecord {
  readonly stepOrder: number
  readonly nodeId: string | null
  readonly morphismId: string | null
  readonly text: string
}

interface EditSpan {
  readonly kind: 'edit'
  readonly id: string
  readonly origStart: number
  readonly origEnd: number
  curStart: number
  curEnd: number
  readonly originalText: string
  readonly snapshots: SnapshotRecord[]
  readonly provenance: ReviewProvenance[]
  readonly advisories: PatchAdvisory[]
}

type PartitionSpan = SameSpan | EditSpan

interface Delta { readonly start: number; readonly end: number; readonly delta: number }

interface TrackedSuggestion {
  readonly id: string
  curStart: number
  curEnd: number
  readonly from: string
  readonly to: string
  readonly nodeId: string
  readonly morphismId: string
  readonly meta?: PatchMeta
  readonly advisories: PatchAdvisory[]
  superseded: boolean
  supersededByNodeId?: string
}

interface TrackedAnnotation {
  readonly id: string
  curStart: number
  curEnd: number
  readonly nodeId: string
  readonly morphismId: string
  readonly advisories: PatchAdvisory[]
  attached: boolean
}

/**
 * Overlap predicate for half-open ranges. A zero-width point `[x, x)` overlaps `[a, b)` only
 * when strictly inside (`a < x < b`), or when both are zero-width at the same offset `x`.
 */
function rangesOverlap(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  if (aStart === aEnd && bStart === bEnd) return aStart === bStart
  if (aStart === aEnd) return aStart > bStart && aStart < bEnd
  if (bStart === bEnd) return bStart > aStart && bStart < aEnd
  return aStart < bEnd && bStart < aEnd
}

/** Shift a non-overlapping span `[start, end)` together across sorted active patches. */
function shiftSpan(start: number, end: number, deltas: readonly Delta[]): readonly [number, number] {
  let shift = 0
  for (const p of deltas) {
    if (start >= p.end) shift += p.delta
    else break
  }
  return [start + shift, end + shift]
}

const currentTextOf = (span: PartitionSpan): string =>
  span.kind === 'same' ? span.text : span.snapshots[span.snapshots.length - 1].text

function textOfSpanAt(span: PartitionSpan, stepOrder: number): string {
  if (span.kind === 'same') return span.text
  let chosen = span.snapshots[0].text
  for (const snap of span.snapshots) {
    if (snap.stepOrder <= stepOrder) chosen = snap.text
    else break
  }
  return chosen
}

function reindexPartition(spans: PartitionSpan[]): void {
  let cursor = 0
  for (const span of spans) {
    const len = currentTextOf(span).length
    span.curStart = cursor
    span.curEnd = cursor + len
    cursor += len
  }
}

/** Split any `'same'` span strictly containing `offset` so `[start, end)` aligns on span boundaries. */
function splitSameAt(spans: PartitionSpan[], offset: number): void {
  const idx = spans.findIndex(s => s.kind === 'same' && s.curStart < offset && offset < s.curEnd)
  if (idx < 0) return
  const s = spans[idx] as SameSpan
  const cut = offset - s.curStart
  spans.splice(
    idx,
    1,
    { kind: 'same', origStart: s.origStart, origEnd: s.origStart + cut, curStart: s.curStart, curEnd: offset, text: s.text.slice(0, cut) },
    { kind: 'same', origStart: s.origStart + cut, origEnd: s.origEnd, curStart: offset, curEnd: s.curEnd, text: s.text.slice(cut) },
  )
}

export function buildReviewState(trace: PipelineTrace): ReviewState {
  const partition: PartitionSpan[] = trace.original.length > 0
    ? [{ kind: 'same', origStart: 0, origEnd: trace.original.length, curStart: 0, curEnd: trace.original.length, text: trace.original }]
    : []

  const suggestions: TrackedSuggestion[] = []
  const annotations: TrackedAnnotation[] = []
  const passageNotes: ReviewPassageNote[] = []
  let editSeq = 0
  let suggestionSeq = 0
  let annotationSeq = 0

  for (let stepIdx = 0; stepIdx < trace.steps.length; stepIdx++) {
    const step = trace.steps[stepIdx]
    const stepOrder = stepIdx + 1
    for (const meta of step.meta) passageNotes.push({ nodeId: step.nodeId, morphismId: step.morphismId, meta })
    if (step.status !== 'applied' && step.status !== 'unchanged') continue

    const activePatches = step.patches.filter(p => p.to !== undefined && p.preselect !== false)
    const unselectedPatches = step.patches.filter(p => p.to !== undefined && p.preselect === false)
    const pureAnnotations = step.patches.filter(p => p.to === undefined)
    const deltas: Delta[] = activePatches.map(p => ({ start: p.start, end: p.end, delta: p.to!.length - (p.end - p.start) }))
    const attachedByPatch = new Map<number, PatchAdvisory[]>()

    for (const item of suggestions) {
      if (item.superseded) continue
      if (activePatches.some(p => rangesOverlap(item.curStart, item.curEnd, p.start, p.end))) {
        item.superseded = true
        item.supersededByNodeId = step.nodeId
      } else {
        ;[item.curStart, item.curEnd] = shiftSpan(item.curStart, item.curEnd, deltas)
      }
    }

    for (const ann of annotations) {
      if (ann.attached) continue
      const hit = activePatches.findIndex(p => rangesOverlap(ann.curStart, ann.curEnd, p.start, p.end))
      if (hit >= 0) {
        ann.attached = true
        const list = attachedByPatch.get(hit) ?? []
        list.push(...ann.advisories)
        attachedByPatch.set(hit, list)
      } else {
        ;[ann.curStart, ann.curEnd] = shiftSpan(ann.curStart, ann.curEnd, deltas)
      }
    }

    // Apply active patches right-to-left so earlier curStart/curEnd stay valid within this step.
    for (let pi = activePatches.length - 1; pi >= 0; pi--) {
      const p = activePatches[pi]
      const replacement = p.to!
      const advisories = [...(p.meta?.advisories ?? []), ...(attachedByPatch.get(pi) ?? [])]
      const prov: ReviewProvenance = {
        nodeId: step.nodeId,
        morphismId: step.morphismId,
        ...(p.meta !== undefined ? { meta: p.meta } : {}),
      }

      splitSameAt(partition, p.start)
      splitSameAt(partition, p.end)

      // Locate touched spans; a zero-width insertion at a boundary inserts cleanly without merging neighbors.
      const touchedIndices: number[] = []
      if (p.start === p.end) {
        const insideEdit = partition.findIndex(s => s.kind === 'edit' && s.curStart < p.start && p.start < s.curEnd)
        if (insideEdit >= 0) touchedIndices.push(insideEdit)
      } else {
        for (let k = 0; k < partition.length; k++) {
          if (partition[k].curStart < p.end && p.start < partition[k].curEnd) touchedIndices.push(k)
        }
      }

      if (!touchedIndices.length) {
        const idx = partition.findIndex(s => s.curStart >= p.start)
        const insertAt = idx < 0 ? partition.length : idx
        const origOffset = insertAt < partition.length ? partition[insertAt].origStart : trace.original.length
        partition.splice(insertAt, 0, {
          kind: 'edit',
          id: `edit-${++editSeq}`,
          origStart: origOffset,
          origEnd: origOffset,
          curStart: p.start,
          curEnd: p.start + replacement.length,
          originalText: '',
          snapshots: [
            { stepOrder: 0, nodeId: null, morphismId: null, text: '' },
            { stepOrder, nodeId: step.nodeId, morphismId: step.morphismId, text: replacement },
          ],
          provenance: [prov],
          advisories,
        })
        continue
      }

      const first = touchedIndices[0]
      const last = touchedIndices[touchedIndices.length - 1]
      const touched = partition.slice(first, last + 1)
      const blockCurStart = touched[0].curStart
      const blockOriginal = touched.map(s => textOfSpanAt(s, 0)).join('')
      const blockCurrent = touched.map(currentTextOf).join('')
      const blockNext = blockCurrent.slice(0, p.start - blockCurStart) + replacement + blockCurrent.slice(p.end - blockCurStart)

      const priorSteps = new Map<number, { nodeId: string | null; morphismId: string | null }>()
      const mergedProv: ReviewProvenance[] = []
      const mergedAdv: PatchAdvisory[] = []
      for (const s of touched) {
        if (s.kind !== 'edit') continue
        for (const snap of s.snapshots) {
          if (snap.stepOrder > 0 && !priorSteps.has(snap.stepOrder)) {
            priorSteps.set(snap.stepOrder, { nodeId: snap.nodeId, morphismId: snap.morphismId })
          }
        }
        mergedProv.push(...s.provenance)
        mergedAdv.push(...s.advisories)
      }
      mergedProv.push(prov)
      mergedAdv.push(...advisories)

      const snapshots: SnapshotRecord[] = [{ stepOrder: 0, nodeId: null, morphismId: null, text: blockOriginal }]
      for (const [priorOrder, info] of [...priorSteps.entries()].sort((a, b) => a[0] - b[0])) {
        const text = touched.map(s => textOfSpanAt(s, priorOrder)).join('')
        if (text !== snapshots[snapshots.length - 1].text) {
          snapshots.push({ stepOrder: priorOrder, nodeId: info.nodeId, morphismId: info.morphismId, text })
        }
      }
      if (blockNext !== snapshots[snapshots.length - 1].text || snapshots.length === 1) {
        snapshots.push({ stepOrder, nodeId: step.nodeId, morphismId: step.morphismId, text: blockNext })
      }

      partition.splice(first, last - first + 1, {
        kind: 'edit',
        id: `edit-${++editSeq}`,
        origStart: touched[0].origStart,
        origEnd: touched[touched.length - 1].origEnd,
        curStart: blockCurStart,
        curEnd: blockCurStart + blockNext.length,
        originalText: blockOriginal,
        snapshots,
        provenance: mergedProv,
        advisories: mergedAdv,
      })
    }

    reindexPartition(partition)

    for (const p of unselectedPatches) {
      const [curStart, curEnd] = shiftSpan(p.start, p.end, deltas)
      suggestions.push({
        id: `suggestion-${++suggestionSeq}`,
        curStart,
        curEnd,
        from: step.before.slice(p.start, p.end),
        to: p.to!,
        nodeId: step.nodeId,
        morphismId: step.morphismId,
        ...(p.meta !== undefined ? { meta: p.meta } : {}),
        advisories: [...(p.meta?.advisories ?? [])],
        superseded: false,
      })
    }

    for (const p of pureAnnotations) {
      const adv = p.meta?.advisories
      if (!adv?.length) continue
      const [curStart, curEnd] = shiftSpan(p.start, p.end, deltas)
      const owningEdit = partition.find(
        (s): s is EditSpan => s.kind === 'edit' && rangesOverlap(curStart, curEnd, s.curStart, s.curEnd),
      )
      if (owningEdit) owningEdit.advisories.push(...adv)
      else annotations.push({ id: `annotation-${++annotationSeq}`, curStart, curEnd, nodeId: step.nodeId, morphismId: step.morphismId, advisories: [...adv], attached: false })
    }
  }

  const edits: ReviewEditItem[] = partition
    .filter((s): s is EditSpan => s.kind === 'edit')
    .map(span => {
      const steps = span.snapshots.map((snap, stepIndex) => ({
        stepIndex,
        nodeId: snap.nodeId,
        morphismId: snap.morphismId,
        text: snap.text,
      }))
      return {
        kind: 'edit',
        id: span.id,
        start: span.curStart,
        end: span.curEnd,
        origStart: span.origStart,
        origEnd: span.origEnd,
        originalText: span.originalText,
        finalText: steps[steps.length - 1].text,
        steps,
        activeStepIndex: steps.length - 1,
        provenance: span.provenance,
        advisories: span.advisories,
      }
    })

  // Group mutually overlapping non-superseded suggestions so at most one can be enabled at a time.
  const live = suggestions.filter(s => !s.superseded)
  const groupById = new Map<string, string>()
  let groupSeq = 0
  for (let i = 0; i < live.length; i++) {
    for (let j = i + 1; j < live.length; j++) {
      if (!rangesOverlap(live[i].curStart, live[i].curEnd, live[j].curStart, live[j].curEnd)) continue
      const groupId = groupById.get(live[i].id) ?? groupById.get(live[j].id) ?? `conflict-${++groupSeq}`
      groupById.set(live[i].id, groupId)
      groupById.set(live[j].id, groupId)
    }
  }

  const reviewSuggestions: ReviewSuggestionItem[] = suggestions.map(item => ({
    kind: 'suggestion',
    id: item.id,
    start: item.curStart,
    end: item.curEnd,
    from: item.from,
    to: item.to,
    nodeId: item.nodeId,
    morphismId: item.morphismId,
    ...(item.meta !== undefined ? { meta: item.meta } : {}),
    advisories: item.advisories,
    superseded: item.superseded,
    ...(item.supersededByNodeId !== undefined ? { supersededByNodeId: item.supersededByNodeId } : {}),
    ...(groupById.has(item.id) ? { conflictGroupId: groupById.get(item.id)! } : {}),
    enabled: false,
  }))

  const reviewAnnotations: ReviewAnnotationItem[] = annotations
    .filter(ann => !ann.attached)
    .map(ann => ({
      id: ann.id,
      start: ann.curStart,
      end: ann.curEnd,
      excerpt: trace.output.slice(ann.curStart, ann.curEnd),
      nodeId: ann.nodeId,
      morphismId: ann.morphismId,
      advisories: ann.advisories,
    }))

  return { original: trace.original, finalOutput: trace.output, edits, suggestions: reviewSuggestions, annotations: reviewAnnotations, passageNotes }
}

export function toggleReviewItem(state: ReviewState, itemId: string): ReviewState {
  const edit = state.edits.find(item => item.id === itemId)
  if (edit) return setReviewItemStep(state, itemId, edit.activeStepIndex === 0 ? edit.steps.length - 1 : 0)

  const target = state.suggestions.find(item => item.id === itemId)
  if (!target || target.superseded) return state
  const nextEnabled = !target.enabled
  return {
    ...state,
    suggestions: state.suggestions.map(item =>
      item.id === itemId ? { ...item, enabled: nextEnabled }
      : nextEnabled && target.conflictGroupId && item.conflictGroupId === target.conflictGroupId
        ? { ...item, enabled: false }
        : item,
    ),
  }
}

export function setReviewItemStep(state: ReviewState, itemId: string, stepIndex: number): ReviewState {
  const idx = state.edits.findIndex(item => item.id === itemId)
  if (idx < 0) return state
  const target = state.edits[idx]
  if (!Number.isInteger(stepIndex) || stepIndex < 0 || stepIndex >= target.steps.length || target.activeStepIndex === stepIndex) return state
  return { ...state, edits: state.edits.map((item, i) => i === idx ? { ...item, activeStepIndex: stepIndex } : item) }
}

export function setAllReviewItems(state: ReviewState, acceptEdits: boolean): ReviewState {
  return {
    ...state,
    edits: state.edits.map(item => ({ ...item, activeStepIndex: acceptEdits ? item.steps.length - 1 : 0 })),
    suggestions: acceptEdits ? state.suggestions : state.suggestions.map(item => item.enabled ? { ...item, enabled: false } : item),
  }
}

/** Build ordered non-overlapping inline spans over `state.finalOutput` for review UIs and live overlays. */
export function buildReviewInlineSpans(state: ReviewState): readonly ReviewInlineSpan[] {
  const marked: ReviewInlineSpan[] = [
    ...state.edits.map(edit => ({ kind: 'edit' as const, start: edit.start, end: edit.end, id: edit.id })),
    ...state.suggestions
      .filter(s => !s.superseded && s.enabled)
      .map(s => ({ kind: 'suggestion' as const, start: s.start, end: s.end, id: s.id })),
    ...state.annotations.map(a => ({ kind: 'annotation' as const, start: a.start, end: a.end, id: a.id })),
  ].sort((a, b) => a.start - b.start || a.end - b.end)

  const spans: ReviewInlineSpan[] = []
  let cursor = 0
  for (const item of marked) {
    if (item.start < cursor) continue
    if (item.start > cursor) spans.push({ kind: 'plain', start: cursor, end: item.start })
    spans.push(item)
    cursor = item.end
  }
  if (cursor < state.finalOutput.length) spans.push({ kind: 'plain', start: cursor, end: state.finalOutput.length })
  return spans
}

export function renderReviewedText(state: ReviewState): string {
  const replacements = [
    ...state.edits
      .map(edit => ({ start: edit.start, end: edit.end, text: edit.steps[edit.activeStepIndex].text, finalText: edit.finalText }))
      .filter(rep => rep.text !== rep.finalText),
    ...state.suggestions
      .filter(s => !s.superseded && s.enabled)
      .map(s => ({ start: s.start, end: s.end, text: s.to })),
  ].sort((a, b) => a.start - b.start || a.end - b.end)

  if (!replacements.length) return state.finalOutput
  const parts: string[] = []
  let cursor = 0
  for (const rep of replacements) {
    parts.push(state.finalOutput.slice(cursor, rep.start), rep.text)
    cursor = rep.end
  }
  parts.push(state.finalOutput.slice(cursor))
  return parts.join('')
}
