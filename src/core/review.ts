/**
 * Headless step-reversible review state machine built purely over `PipelineTrace`.
 *
 * Guarantees:
 * - Disjoint edits across steps stay independently toggleable with full provenance.
 * - Overlapping edits across steps merge by original-coordinate connected components into
 *   compound blocks carrying exact ordered step snapshots, enabling step-by-step rollback.
 * - Upstream `preselect: false` suggestions covered by a downstream active edit are marked
 *   `superseded`; overlapping non-superseded suggestions share a `conflictGroupId` so at most
 *   one can be enabled at a time.
 * - Pure span annotations (`to === undefined`) falling inside a downstream edited span attach
 *   their advisories onto that edit block; otherwise their coordinates map forward cleanly.
 */

import type {
  PatchAdvisory,
  PatchMeta,
  PipelineTrace,
  ReviewAnnotationItem,
  ReviewEditItem,
  ReviewPassageNote,
  ReviewProvenance,
  ReviewState,
  ReviewStepSnapshot,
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

function advisoriesFromMeta(meta?: PatchMeta): PatchAdvisory[] {
  if (!meta) return []
  const out: PatchAdvisory[] = []
  if (meta.advisories?.length) {
    for (const item of meta.advisories) out.push(item)
  }
  if (meta.message && !out.some(item => item.message === meta.message)) {
    out.push({ severity: meta.severity ?? 'info', message: meta.message })
  }
  return out
}

function rangesOverlap(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  if (aStart === aEnd && bStart === bEnd) return aStart === bStart
  if (aStart === aEnd) return aStart > bStart && aStart < bEnd || aStart === bStart && bStart < bEnd
  if (bStart === bEnd) return bStart > aStart && bStart < aEnd || bStart === aStart && aStart < aEnd
  return aStart < bEnd && bStart < aEnd
}

function textOfSpanAt(span: PartitionSpan, stepOrder: number): string {
  if (span.kind === 'same') return span.text
  let chosen = span.snapshots[0].text
  for (const snap of span.snapshots) {
    if (snap.stepOrder <= stepOrder) chosen = snap.text
    else break
  }
  return chosen
}

function currentTextOf(span: PartitionSpan): string {
  return span.kind === 'same' ? span.text : span.snapshots[span.snapshots.length - 1].text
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

function shiftOffset(offset: number, patches: readonly { start: number; end: number; delta: number }[]): number {
  let result = offset
  for (const p of patches) {
    if (offset >= p.end) result += p.delta
    else break
  }
  return result
}

export function buildReviewState(trace: PipelineTrace): ReviewState {
  let partition: PartitionSpan[] = trace.original.length > 0
    ? [{
        kind: 'same',
        origStart: 0,
        origEnd: trace.original.length,
        curStart: 0,
        curEnd: trace.original.length,
        text: trace.original,
      }]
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

    for (const meta of step.meta) {
      passageNotes.push({ nodeId: step.nodeId, morphismId: step.morphismId, meta })
    }

    if (step.status !== 'applied' && step.status !== 'unchanged') continue

    const activePatches = step.patches.filter(p => p.to !== undefined && p.preselect !== false)
    const unselectedPatches = step.patches.filter(p => p.to !== undefined && p.preselect === false)
    const pureAnnotations = step.patches.filter(p => p.to === undefined)

    const deltas = activePatches.map(p => ({
      start: p.start,
      end: p.end,
      delta: p.to!.length - (p.end - p.start),
    }))

    // Track annotations that overlap this step's active patches so we attach them to the merged edit block.
    const newlyAttachedByPatch = new Map<number, PatchAdvisory[]>()

    // 1. Update prior suggestions against this step's active patches.
    for (const item of suggestions) {
      if (item.superseded) continue
      const hit = activePatches.some(p => rangesOverlap(item.curStart, item.curEnd, p.start, p.end))
      if (hit) {
        item.superseded = true
        item.supersededByNodeId = step.nodeId
      } else {
        item.curStart = shiftOffset(item.curStart, deltas)
        item.curEnd = shiftOffset(item.curEnd, deltas)
      }
    }

    // 2. Update prior annotations against this step's active patches.
    for (const ann of annotations) {
      if (ann.attached) continue
      const patchIndex = activePatches.findIndex(p => rangesOverlap(ann.curStart, ann.curEnd, p.start, p.end))
      if (patchIndex >= 0) {
        ann.attached = true
        const list = newlyAttachedByPatch.get(patchIndex) ?? []
        list.push(...ann.advisories)
        newlyAttachedByPatch.set(patchIndex, list)
      } else {
        ann.curStart = shiftOffset(ann.curStart, deltas)
        ann.curEnd = shiftOffset(ann.curEnd, deltas)
      }
    }

    // 3. Apply this step's active patches into the partition (right-to-left keeps earlier curStart/curEnd intact).
    for (let pi = activePatches.length - 1; pi >= 0; pi--) {
      const p = activePatches[pi]
      const replacement = p.to!
      const attachedAdvisories = newlyAttachedByPatch.get(pi) ?? []
      const patchAdvisories = [...advisoriesFromMeta(p.meta), ...attachedAdvisories]
      const prov: ReviewProvenance = {
        nodeId: step.nodeId,
        morphismId: step.morphismId,
        ...(p.meta !== undefined ? { meta: p.meta } : {}),
      }

      if (partition.length === 0) {
        partition = [{
          kind: 'edit',
          id: `edit-${++editSeq}`,
          origStart: 0,
          origEnd: 0,
          curStart: 0,
          curEnd: replacement.length,
          originalText: '',
          snapshots: [
            { stepOrder: 0, nodeId: null, morphismId: null, text: '' },
            { stepOrder, nodeId: step.nodeId, morphismId: step.morphismId, text: replacement },
          ],
          provenance: [prov],
          advisories: patchAdvisories,
        }]
        continue
      }

      // Find touched partition span indices [firstIdx .. lastIdx].
      let firstIdx = -1
      let lastIdx = -1
      if (p.start === p.end) {
        for (let k = 0; k < partition.length; k++) {
          const s = partition[k]
          if (p.start > s.curStart && p.start < s.curEnd) {
            firstIdx = k
            lastIdx = k
            break
          }
          if (p.start === s.curStart && s.kind === 'same') {
            firstIdx = k
            lastIdx = k
            break
          }
          if (p.start === s.curEnd && k === partition.length - 1) {
            firstIdx = k
            lastIdx = k
            break
          }
        }
        if (firstIdx < 0) {
          // Insert cleanly between two edit blocks at boundary p.start.
          const insertAt = partition.findIndex(s => s.curStart >= p.start)
          const idx = insertAt < 0 ? partition.length : insertAt
          const origOffset = idx < partition.length ? partition[idx].origStart : trace.original.length
          const fresh: EditSpan = {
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
            advisories: patchAdvisories,
          }
          partition.splice(idx, 0, fresh)
          continue
        }
      } else {
        for (let k = 0; k < partition.length; k++) {
          const s = partition[k]
          if (s.curStart < p.end && p.start < s.curEnd) {
            if (firstIdx < 0) firstIdx = k
            lastIdx = k
          }
        }
      }

      const untouchedBefore: PartitionSpan[] = []
      const untouchedAfter: PartitionSpan[] = []
      const touched = partition.slice(firstIdx, lastIdx + 1)

      // Split leading 'same' span if patch starts after its beginning.
      const firstSpan = touched[0]
      if (firstSpan.kind === 'same' && p.start > firstSpan.curStart) {
        const cut = p.start - firstSpan.curStart
        untouchedBefore.push({
          kind: 'same',
          origStart: firstSpan.origStart,
          origEnd: firstSpan.origStart + cut,
          curStart: firstSpan.curStart,
          curEnd: p.start,
          text: firstSpan.text.slice(0, cut),
        })
        touched[0] = {
          kind: 'same',
          origStart: firstSpan.origStart + cut,
          origEnd: firstSpan.origEnd,
          curStart: p.start,
          curEnd: firstSpan.curEnd,
          text: firstSpan.text.slice(cut),
        }
      }

      // Split trailing 'same' span if patch ends before its end.
      const lastSpan = touched[touched.length - 1]
      if (lastSpan.kind === 'same' && p.end < lastSpan.curEnd) {
        const cut = p.end - lastSpan.curStart
        touched[touched.length - 1] = {
          kind: 'same',
          origStart: lastSpan.origStart,
          origEnd: lastSpan.origStart + cut,
          curStart: lastSpan.curStart,
          curEnd: p.end,
          text: lastSpan.text.slice(0, cut),
        }
        untouchedAfter.push({
          kind: 'same',
          origStart: lastSpan.origStart + cut,
          origEnd: lastSpan.origEnd,
          curStart: p.end,
          curEnd: lastSpan.curEnd,
          text: lastSpan.text.slice(cut),
        })
      }

      // Build combined EditSpan preserving exact snapshots for every step that edited any touched sub-span.
      const blockCurStart = touched[0].curStart
      const blockCurEnd = touched[touched.length - 1].curEnd
      const blockOrigStart = touched[0].origStart
      const blockOrigEnd = touched[touched.length - 1].origEnd
      const blockOriginalText = touched.map(s => textOfSpanAt(s, 0)).join('')
      const blockCurrentText = touched.map(currentTextOf).join('')
      const relStart = p.start - blockCurStart
      const relEnd = p.end - blockCurStart
      const blockNextText = blockCurrentText.slice(0, relStart) + replacement + blockCurrentText.slice(relEnd)

      // Collect all distinct prior step orders present in any touched EditSpan.
      const priorStepInfo = new Map<number, { nodeId: string | null; morphismId: string | null }>()
      const mergedProvenance: ReviewProvenance[] = []
      const mergedAdvisories: PatchAdvisory[] = []
      for (const s of touched) {
        if (s.kind === 'edit') {
          for (const snap of s.snapshots) {
            if (snap.stepOrder > 0 && !priorStepInfo.has(snap.stepOrder)) {
              priorStepInfo.set(snap.stepOrder, { nodeId: snap.nodeId, morphismId: snap.morphismId })
            }
          }
          mergedProvenance.push(...s.provenance)
          mergedAdvisories.push(...s.advisories)
        }
      }
      mergedProvenance.push(prov)
      mergedAdvisories.push(...patchAdvisories)

      const snapshots: SnapshotRecord[] = [
        { stepOrder: 0, nodeId: null, morphismId: null, text: blockOriginalText },
      ]
      const orderedPrior = [...priorStepInfo.entries()].sort((a, b) => a[0] - b[0])
      for (const [priorOrder, info] of orderedPrior) {
        const snapText = touched.map(s => textOfSpanAt(s, priorOrder)).join('')
        if (snapText !== snapshots[snapshots.length - 1].text) {
          snapshots.push({ stepOrder: priorOrder, nodeId: info.nodeId, morphismId: info.morphismId, text: snapText })
        }
      }
      if (blockNextText !== snapshots[snapshots.length - 1].text) {
        snapshots.push({ stepOrder, nodeId: step.nodeId, morphismId: step.morphismId, text: blockNextText })
      } else if (snapshots.length === 1) {
        snapshots.push({ stepOrder, nodeId: step.nodeId, morphismId: step.morphismId, text: blockNextText })
      }

      const merged: EditSpan = {
        kind: 'edit',
        id: `edit-${++editSeq}`,
        origStart: blockOrigStart,
        origEnd: blockOrigEnd,
        curStart: blockCurStart,
        curEnd: blockCurEnd - (p.end - p.start) + replacement.length,
        originalText: blockOriginalText,
        snapshots,
        provenance: mergedProvenance,
        advisories: mergedAdvisories,
      }

      partition.splice(firstIdx, lastIdx - firstIdx + 1, ...untouchedBefore, merged, ...untouchedAfter)
    }

    reindexPartition(partition)

    // 4. Register this step's own unselected suggestions (shifted past this step's non-overlapping active patches).
    for (const p of unselectedPatches) {
      suggestions.push({
        id: `suggestion-${++suggestionSeq}`,
        curStart: shiftOffset(p.start, deltas),
        curEnd: shiftOffset(p.end, deltas),
        from: step.before.slice(p.start, p.end),
        to: p.to!,
        nodeId: step.nodeId,
        morphismId: step.morphismId,
        ...(p.meta !== undefined ? { meta: p.meta } : {}),
        advisories: advisoriesFromMeta(p.meta),
        superseded: false,
      })
    }

    // 5. Register this step's own pure span annotations.
    for (const p of pureAnnotations) {
      const adv = advisoriesFromMeta(p.meta)
      if (!adv.length) continue
      const mappedStart = shiftOffset(p.start, deltas)
      const mappedEnd = shiftOffset(p.end, deltas)
      // If it overlaps an existing edit block in final coordinates, attach directly to that block.
      const owningEdit = partition.find(
        (s): s is EditSpan => s.kind === 'edit' && rangesOverlap(mappedStart, mappedEnd, s.curStart, s.curEnd),
      )
      if (owningEdit) {
        owningEdit.advisories.push(...adv)
      } else {
        annotations.push({
          id: `annotation-${++annotationSeq}`,
          curStart: mappedStart,
          curEnd: mappedEnd,
          nodeId: step.nodeId,
          morphismId: step.morphismId,
          advisories: adv,
          attached: false,
        })
      }
    }
  }

  // Build final ReviewEditItem list.
  const edits: ReviewEditItem[] = partition
    .filter((s): s is EditSpan => s.kind === 'edit')
    .map(span => {
      const steps: ReviewStepSnapshot[] = span.snapshots.map((snap, idx) => ({
        stepIndex: idx,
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

  // Compute conflict groups among non-superseded suggestions whose coordinates overlap.
  const liveSuggestions = suggestions.filter(s => !s.superseded)
  const groupById = new Map<string, string>()
  let groupSeq = 0
  for (let i = 0; i < liveSuggestions.length; i++) {
    const a = liveSuggestions[i]
    for (let j = i + 1; j < liveSuggestions.length; j++) {
      const b = liveSuggestions[j]
      if (!rangesOverlap(a.curStart, a.curEnd, b.curStart, b.curEnd)) continue
      const existing = groupById.get(a.id) ?? groupById.get(b.id)
      const groupId = existing ?? `conflict-${++groupSeq}`
      groupById.set(a.id, groupId)
      groupById.set(b.id, groupId)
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

  return {
    original: trace.original,
    finalOutput: trace.output,
    edits,
    suggestions: reviewSuggestions,
    annotations: reviewAnnotations,
    passageNotes,
  }
}

/**
 * Toggle an edit item (between its final snapshot and original snapshot `0`)
 * or toggle a non-superseded suggestion item (respecting mutual exclusion within `conflictGroupId`).
 */
export function toggleReviewItem(state: ReviewState, itemId: string): ReviewState {
  const editIndex = state.edits.findIndex(item => item.id === itemId)
  if (editIndex >= 0) {
    const target = state.edits[editIndex]
    const nextStep = target.activeStepIndex === 0 ? target.steps.length - 1 : 0
    return setReviewItemStep(state, itemId, nextStep)
  }

  const suggestionIndex = state.suggestions.findIndex(item => item.id === itemId)
  if (suggestionIndex < 0) return state
  const target = state.suggestions[suggestionIndex]
  if (target.superseded) return state

  const nextEnabled = !target.enabled
  return {
    ...state,
    suggestions: state.suggestions.map(item => {
      if (item.id === itemId) return { ...item, enabled: nextEnabled }
      if (nextEnabled && target.conflictGroupId && item.conflictGroupId === target.conflictGroupId) {
        return { ...item, enabled: false }
      }
      return item
    }),
  }
}

/**
 * Select a specific snapshot step on an edit item (e.g. step `1` keeps an earlier
 * deterministic acronym merge while undoing a later LLM rewrite).
 */
export function setReviewItemStep(state: ReviewState, itemId: string, stepIndex: number): ReviewState {
  const index = state.edits.findIndex(item => item.id === itemId)
  if (index < 0) return state
  const target = state.edits[index]
  if (!Number.isInteger(stepIndex) || stepIndex < 0 || stepIndex >= target.steps.length) return state
  if (target.activeStepIndex === stepIndex) return state
  return {
    ...state,
    edits: state.edits.map((item, i) => i === index ? { ...item, activeStepIndex: stepIndex } : item),
  }
}

/** Switch all edit items together to final (`true`) or original (`false`). */
export function setAllReviewItems(state: ReviewState, acceptEdits: boolean): ReviewState {
  return {
    ...state,
    edits: state.edits.map(item => ({
      ...item,
      activeStepIndex: acceptEdits ? item.steps.length - 1 : 0,
    })),
    suggestions: acceptEdits
      ? state.suggestions
      : state.suggestions.map(item => item.enabled ? { ...item, enabled: false } : item),
  }
}

/** Render the current reviewed text purely from `state` without re-running any morphism. */
export function renderReviewedText(state: ReviewState): string {
  const replacements: { readonly start: number; readonly end: number; readonly text: string }[] = []

  for (const edit of state.edits) {
    const selected = edit.steps[edit.activeStepIndex].text
    if (selected !== edit.finalText) {
      replacements.push({ start: edit.start, end: edit.end, text: selected })
    }
  }

  for (const suggestion of state.suggestions) {
    if (!suggestion.superseded && suggestion.enabled) {
      replacements.push({ start: suggestion.start, end: suggestion.end, text: suggestion.to })
    }
  }

  if (!replacements.length) return state.finalOutput
  replacements.sort((a, b) => a.start - b.start || a.end - b.end)

  const parts: string[] = []
  let cursor = 0
  for (const rep of replacements) {
    parts.push(state.finalOutput.slice(cursor, rep.start), rep.text)
    cursor = rep.end
  }
  parts.push(state.finalOutput.slice(cursor))
  return parts.join('')
}
