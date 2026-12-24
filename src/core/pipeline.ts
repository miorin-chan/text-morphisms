import { inspectInstances, type MorphismRegistry } from './registry.js'
import { validateConfig } from './schema.js'
import type {
  AbortSignalLike,
  MorphismContext,
  MorphismResult,
  PassageMeta,
  Patch,
  PatchMeta,
  PatchValidationError,
  PipelineNodeSpec,
  PipelineSpec,
  PipelineTrace,
  SegmentResult,
  SegmentSpan,
  SpanValidationError,
  StepStatus,
  StepTrace,
  TextMorphism,
  TextSpan,
} from './types.js'

export type PatchValidationResult =
  | { readonly ok: true; readonly patches: readonly Patch[] }
  | { readonly ok: false; readonly errors: readonly PatchValidationError[] }

export type SpanValidationResult =
  | { readonly ok: true; readonly spans: readonly TextSpan[] }
  | { readonly ok: false; readonly errors: readonly SpanValidationError[] }

function isSurrogateSplit(text: string, index: number): boolean {
  if (index <= 0 || index >= text.length) return false
  const prev = text.charCodeAt(index - 1)
  const next = text.charCodeAt(index)
  return prev >= 0xd800 && prev <= 0xdbff && next >= 0xdc00 && next <= 0xdfff
}

/**
 * Validate and normalize one morphism's patches against its input `text`:
 * - Integer UTF-16 bounds `0 <= start <= end <= text.length`, never splitting a surrogate pair.
 * - Sorted and non-overlapping; forbids duplicate zero-width patches at the exact same offset.
 * - Strips no-op replacements without advisories, or converts them to pure annotations if advisories exist.
 */
export function validatePatches(text: string, raw: readonly Patch[]): PatchValidationResult {
  if (!Array.isArray(raw)) {
    return { ok: false, errors: [{ index: -1, code: 'invalid-patch-array', message: 'patches must be an array' }] }
  }

  const errors: PatchValidationError[] = []
  const normalized: Patch[] = []
  let prevStart = -1
  let prevEnd = -1

  for (let i = 0; i < raw.length; i++) {
    const patch = raw[i]
    if (!patch || typeof patch !== 'object') {
      errors.push({ index: i, code: 'invalid-patch', message: 'patch must be an object' })
      continue
    }
    const { start, end, to, preselect, meta } = patch
    if (!Number.isInteger(start) || !Number.isInteger(end) || start > end) {
      errors.push({ index: i, code: 'invalid-range', message: `invalid range [${String(start)}, ${String(end)})` })
      continue
    }
    if (start < 0 || end > text.length) {
      errors.push({ index: i, code: 'out-of-bounds', message: `range [${start}, ${end}) exceeds text length ${text.length}` })
      continue
    }
    if (isSurrogateSplit(text, start) || isSurrogateSplit(text, end)) {
      errors.push({ index: i, code: 'surrogate-split', message: `range [${start}, ${end}) splits a UTF-16 surrogate pair` })
      continue
    }
    if (to !== undefined && typeof to !== 'string') {
      errors.push({ index: i, code: 'invalid-replacement', message: 'patch.to must be a string or undefined' })
      continue
    }
    if (preselect !== undefined && typeof preselect !== 'boolean') {
      errors.push({ index: i, code: 'invalid-preselect', message: 'patch.preselect must be a boolean or undefined' })
      continue
    }
    if (prevEnd >= 0) {
      if (start < prevEnd) {
        errors.push({ index: i, code: 'unsorted-or-overlapping', message: `range [${start}, ${end}) overlaps or precedes [${prevStart}, ${prevEnd})` })
        continue
      }
      if (start === prevEnd && start === end && prevStart === prevEnd) {
        errors.push({ index: i, code: 'duplicate-zero-width', message: `duplicate zero-width patch at offset ${start}` })
        continue
      }
    }

    prevStart = start
    prevEnd = end

    if (to === undefined || to === text.slice(start, end)) {
      if (meta?.advisories?.length) normalized.push({ start, end, meta })
      continue
    }

    normalized.push({ start, end, to, preselect: preselect ?? true, ...(meta !== undefined ? { meta } : {}) })
  }

  return errors.length ? { ok: false, errors } : { ok: true, patches: normalized }
}

function validateSegmentSpans(
  text: string,
  raw: readonly SegmentSpan[],
): { readonly ok: true; readonly spans: readonly TextSpan[]; readonly activeSpans: readonly SegmentSpan[] }
  | { readonly ok: false; readonly errors: readonly SpanValidationError[] } {
  if (!Array.isArray(raw)) {
    return { ok: false, errors: [{ index: -1, code: 'invalid-span-array', message: 'spans must be an array' }] }
  }
  const errors: SpanValidationError[] = []
  const normalized: TextSpan[] = []
  const activeSpans: SegmentSpan[] = []
  let prevStart = -1
  let prevEnd = -1

  for (let i = 0; i < raw.length; i++) {
    const span = raw[i]
    if (!span || typeof span !== 'object') {
      errors.push({ index: i, code: 'invalid-span', message: 'span must be an object' })
      continue
    }
    const { start, end, trimEndLength } = span
    if (!Number.isInteger(start) || !Number.isInteger(end) || start >= end) {
      errors.push({ index: i, code: 'invalid-range', message: `invalid span [${String(start)}, ${String(end)})` })
      continue
    }
    if (start < 0 || end > text.length) {
      errors.push({ index: i, code: 'out-of-bounds', message: `span [${start}, ${end}) exceeds text length ${text.length}` })
      continue
    }
    if (isSurrogateSplit(text, start) || isSurrogateSplit(text, end)) {
      errors.push({ index: i, code: 'surrogate-split', message: `span [${start}, ${end}) splits a UTF-16 surrogate pair` })
      continue
    }
    if (prevEnd >= 0 && start < prevEnd) {
      errors.push({ index: i, code: 'unsorted-or-overlapping', message: `span [${start}, ${end}) overlaps or precedes [${prevStart}, ${prevEnd})` })
      continue
    }
    prevStart = start
    prevEnd = end
    normalized.push({ start, end })
    activeSpans.push(typeof trimEndLength === 'function' ? { start, end, trimEndLength } : { start, end })
  }

  return errors.length ? { ok: false, errors } : { ok: true, spans: normalized, activeSpans }
}

/**
 * Validate a segmenter's spans against its input `text`:
 * - Strictly non-empty integer UTF-16 bounds `0 <= start < end <= text.length`.
 * - Never splits a UTF-16 surrogate pair.
 * - Sorted and non-overlapping (`prev.end <= next.start`).
 */
export function validateSpans(text: string, raw: readonly SegmentSpan[]): SpanValidationResult {
  const checked = validateSegmentSpans(text, raw)
  return checked.ok ? { ok: true, spans: checked.spans } : checked
}

function validTrimCount(spanText: string, fn?: (text: string) => number): number {
  if (!fn) return 0
  const count = fn(spanText)
  if (!Number.isInteger(count) || count <= 0 || count >= spanText.length) return 0
  return isSurrogateSplit(spanText, spanText.length - count) ? 0 : count
}

function patchOverlapsRange(patch: Patch, start: number, end: number): boolean {
  if (patch.start === patch.end) return patch.start > start && patch.start < end
  return patch.start < end && start < patch.end
}

/**
 * Mechanically trim `trimCount` trailing UTF-16 code units from the output of
 * `applyPatches(chunkText, patches)` directly on the validated `Patch[]`, preserving
 * metadata, advisories, and `preselect` without re-running diff alignment.
 */
function trimOutputTailFromPatches(
  chunkText: string,
  patches: readonly Patch[],
  trimCount: number,
): readonly Patch[] {
  const nextActive: Patch[] = []
  const inactive: Patch[] = []
  for (const patch of patches) {
    if (patch.to !== undefined && patch.preselect !== false) nextActive.push({ ...patch })
    else inactive.push(patch)
  }

  const extraDeletes: Patch[] = []
  let rem = trimCount
  let cursor = chunkText.length

  for (let i = nextActive.length - 1; i >= 0 && rem > 0; i--) {
    const patch = nextActive[i]
    if (cursor > patch.end) {
      const cut = Math.min(rem, cursor - patch.end)
      extraDeletes.push({ start: cursor - cut, end: cursor, to: '', preselect: true })
      rem -= cut
    }
    if (rem > 0 && patch.to!.length > 0) {
      const cut = Math.min(rem, patch.to!.length)
      nextActive[i] = { ...patch, to: patch.to!.slice(0, patch.to!.length - cut) }
      rem -= cut
    }
    cursor = patch.start
  }

  if (rem > 0 && cursor > 0) {
    const cut = Math.min(rem, cursor)
    extraDeletes.push({ start: cursor - cut, end: cursor, to: '', preselect: true })
  }

  extraDeletes.reverse()
  const survivingInactive: Patch[] = []
  for (const patch of inactive) {
    const hitIdx = extraDeletes.findIndex(del => patchOverlapsRange(patch, del.start, del.end))
    if (hitIdx >= 0) {
      const advisories = patch.meta?.advisories
      if (advisories?.length) {
        const del = extraDeletes[hitIdx]
        extraDeletes[hitIdx] = {
          ...del,
          meta: mergePatchMeta(del.meta, { advisories }),
        }
      }
    } else {
      survivingInactive.push(patch)
    }
  }

  const combined = [...nextActive, ...extraDeletes, ...survivingInactive]
    .sort((a, b) => a.start - b.start || a.end - b.end)
  const coalesced: Patch[] = []
  appendLiftedPatches(coalesced, combined, 0)
  const checked = validatePatches(chunkText, coalesced)
  return checked.ok ? checked.patches : patches
}

function mergePatchMeta(left?: PatchMeta, right?: PatchMeta): PatchMeta | undefined {
  if (!left) return right
  if (!right) return left
  const advisories = [...(left.advisories ?? []), ...(right.advisories ?? [])]
  const detail = left.detail || right.detail ? { ...left.detail, ...right.detail } : undefined
  return {
    ...left,
    ...right,
    ...(advisories.length ? { advisories } : {}),
    ...(detail ? { detail } : {}),
  }
}

/**
 * Lift validated chunk-local patches onto passage coordinates, coalescing
 * compatible zero-width patches that meet at a shared chunk boundary.
 */
function appendLiftedPatches(target: Patch[], chunkPatches: readonly Patch[], offset: number): void {
  for (const raw of chunkPatches) {
    const curr: Patch = { ...raw, start: raw.start + offset, end: raw.end + offset }
    const prev = target.at(-1)
    if (prev && prev.start === prev.end && curr.start === curr.end && prev.start === curr.start) {
      const meta = mergePatchMeta(prev.meta, curr.meta)
      const prevActive = prev.preselect ?? true
      const currActive = curr.preselect ?? true
      if (prev.to !== undefined && curr.to !== undefined && prevActive === currActive) {
        target[target.length - 1] = {
          start: prev.start,
          end: prev.end,
          to: prev.to + curr.to,
          preselect: prevActive,
          ...(meta !== undefined ? { meta } : {}),
        }
        continue
      }
      if (prev.to === undefined && curr.to === undefined) {
        target[target.length - 1] = {
          start: prev.start,
          end: prev.end,
          ...(meta !== undefined ? { meta } : {}),
        }
        continue
      }
      if (prev.to !== undefined && curr.to === undefined) {
        target[target.length - 1] = { ...prev, ...(meta !== undefined ? { meta } : {}) }
        continue
      }
      if (prev.to === undefined && curr.to !== undefined) {
        target[target.length - 1] = { ...curr, ...(meta !== undefined ? { meta } : {}) }
        continue
      }
    }
    target.push(curr)
  }
}

/** Apply all active patches (`to !== undefined && preselect !== false`) to `text`. */
export function applyPatches(text: string, patches: readonly Patch[]): string {
  const checked = validatePatches(text, patches)
  if (!checked.ok) {
    throw new Error(`Invalid patches: ${checked.errors.map(e => `${e.code}@${e.index}`).join(', ')}`)
  }
  const active = checked.patches.filter(patch => patch.to !== undefined && patch.preselect !== false)
  if (!active.length) return text
  const parts: string[] = []
  let cursor = 0
  for (const patch of active) {
    parts.push(text.slice(cursor, patch.start), patch.to!)
    cursor = patch.end
  }
  parts.push(text.slice(cursor))
  return parts.join('')
}

function nowMs(): number {
  const perf = (globalThis as { performance?: { now(): number } }).performance
  return perf ? perf.now() : Date.now()
}

function noopStep(
  node: PipelineNodeSpec,
  status: StepStatus,
  text: string,
  startMs: number,
  extra?: Partial<Pick<StepTrace, 'issues' | 'patchErrors' | 'spanErrors' | 'error'>>,
): StepTrace {
  return {
    nodeId: node.id,
    morphismId: node.morphismId,
    status,
    before: text,
    after: text,
    patches: [],
    meta: [],
    durationMs: Math.max(0, nowMs() - startMs),
    ...extra,
  }
}

async function runWithAbortAndTimeout<T>(
  work: (signal: AbortSignalLike) => T | Promise<T>,
  parent?: AbortSignalLike,
  timeoutMs?: number,
): Promise<{ readonly ok: true; readonly value: T } | { readonly ok: false; readonly status: 'cancelled' | 'timeout' | 'error'; readonly message: string }> {
  let aborted = Boolean(parent?.aborted)
  let timedOut = false
  let reason: unknown = parent?.reason
  const listeners = new Set<() => void>()
  const signal: AbortSignalLike = {
    get aborted() { return aborted },
    get reason() { return reason },
    addEventListener(type, fn, opts) {
      if (type !== 'abort') return
      if (aborted) { fn(); return }
      const wrapped = opts?.once ? () => { listeners.delete(wrapped); fn() } : fn
      listeners.add(wrapped)
    },
    removeEventListener(type, fn) { if (type === 'abort') listeners.delete(fn) },
  }

  let rejectRace!: (err: unknown) => void
  const trigger = (err: unknown, isTimeout: boolean) => {
    if (aborted) return
    aborted = true
    timedOut = isTimeout
    reason = err
    for (const fn of [...listeners]) { try { fn() } catch { /* ignore */ } }
    listeners.clear()
    rejectRace(err)
  }

  const onParent = () => trigger(parent?.reason ?? new Error('Aborted'), false)
  const setTimer = (globalThis as { setTimeout?: (fn: () => void, ms: number) => unknown }).setTimeout
  const clearTimer = (globalThis as { clearTimeout?: (id: unknown) => void }).clearTimeout
  let timer: unknown

  try {
    if (aborted) return { ok: false, status: 'cancelled', message: 'Aborted' }
    const race = new Promise<never>((_, reject) => { rejectRace = reject })
    parent?.addEventListener?.('abort', onParent, { once: true })
    if (timeoutMs !== undefined && timeoutMs > 0 && setTimer) {
      timer = setTimer(() => trigger(new Error('Timeout'), true), timeoutMs)
    }
    const value = await Promise.race([Promise.resolve().then(() => work(signal)), race])
    return { ok: true, value }
  } catch (error) {
    const status = parent?.aborted ? 'cancelled' : timedOut ? 'timeout' : 'error'
    return { ok: false, status, message: error instanceof Error ? error.message : String(error) }
  } finally {
    if (timer !== undefined && clearTimer) clearTimer(timer)
    parent?.removeEventListener?.('abort', onParent)
    listeners.clear()
  }
}

function normalizePassageMeta(meta: readonly PassageMeta[] | undefined): readonly PassageMeta[] {
  return Array.isArray(meta)
    ? meta.filter(m => m && typeof m === 'object' && (m.severity === 'info' || m.severity === 'warn') && typeof m.message === 'string')
    : []
}

/**
 * Higher-order combinator that runs a unary `TextMorphism` sequentially across
 * spans returned by a segmenter and lifts patches back to full-text coordinates.
 */
export function chunkMorphism<Config = unknown>(
  morphism: TextMorphism<Config>,
  segment: (
    text: string,
    ctx?: MorphismContext,
  ) => readonly SegmentSpan[] | SegmentResult | Promise<readonly SegmentSpan[] | SegmentResult>,
): TextMorphism<Config> {
  return async (text, config, ctx) => {
    const rawSeg = await segment(text, ctx)
    const spans = Array.isArray(rawSeg) ? rawSeg : (rawSeg as SegmentResult).spans
    const segMeta = Array.isArray(rawSeg) ? [] : normalizePassageMeta((rawSeg as SegmentResult).meta)
    const checkedSpans = validateSegmentSpans(text, spans)
    if (!checkedSpans.ok) {
      throw new Error(`Invalid spans: ${checkedSpans.errors.map(e => `${e.code}@${e.index}`).join(', ')}`)
    }
    const lifted: Patch[] = []
    const meta: PassageMeta[] = [...segMeta]
    for (const span of checkedSpans.activeSpans) {
      if (ctx?.signal?.aborted) {
        throw ctx.signal.reason instanceof Error ? ctx.signal.reason : new Error('Aborted')
      }
      const rawChunk = text.slice(span.start, span.end)
      const preCut = validTrimCount(rawChunk, span.trimEndLength)
      const chunkText = preCut > 0 ? rawChunk.slice(0, rawChunk.length - preCut) : rawChunk
      const res = await morphism(chunkText, config, ctx)
      const checked = validatePatches(chunkText, res?.patches)
      if (!checked.ok) {
        throw new Error(`Invalid patches: ${checked.errors.map(e => `${e.code}@${e.index}`).join(', ')}`)
      }
      let chunkPatches = checked.patches
      if (span.trimEndLength) {
        const postCut = validTrimCount(applyPatches(chunkText, chunkPatches), span.trimEndLength)
        if (postCut > 0) chunkPatches = trimOutputTailFromPatches(chunkText, chunkPatches, postCut)
      }
      appendLiftedPatches(lifted, chunkPatches, span.start)
      if (preCut > 0) {
        lifted.push({ start: span.end - preCut, end: span.end, to: '', preselect: true })
      }
      meta.push(...normalizePassageMeta(res.meta))
    }
    const combined = validatePatches(text, lifted)
    if (!combined.ok) {
      throw new Error(`Invalid combined patches: ${combined.errors.map(e => `${e.code}@${e.index}`).join(', ')}`)
    }
    return meta.length ? { patches: combined.patches, meta } : { patches: combined.patches }
  }
}

export async function runPipeline(
  original: string,
  spec: PipelineSpec,
  registry: MorphismRegistry,
  ctx?: MorphismContext,
): Promise<PipelineTrace> {
  // Check before running any step, including calls that cannot be undone.
  const { excess } = inspectInstances(spec, registry)
  if (excess) {
    const step = noopStep(excess.node, 'invalid-config', original, nowMs(), {
      issues: [excess.issue],
      error: { code: 'max-instances', message: `Too many instances of "${excess.node.morphismId}"` },
    })
    return { original, output: original, steps: [step], aborted: true }
  }
  let current = original
  let activeSpans: readonly SegmentSpan[] | undefined
  const steps: StepTrace[] = []
  let aborted = false

  for (const node of spec.nodes) {
    const startMs = nowMs()
    if (ctx?.signal?.aborted) {
      aborted = true
      steps.push(noopStep(node, 'cancelled', current, startMs))
      break
    }
    if (!node.enabled) {
      steps.push(noopStep(node, 'disabled', current, startMs))
      continue
    }

    const abortOnError = node.onError === 'abort'
    const def = registry.get(node.morphismId)
    if (!def) {
      steps.push(noopStep(node, 'missing', current, startMs, {
        error: { code: 'missing-morphism', message: `Morphism "${node.morphismId}" is not registered` },
      }))
      if (abortOnError) { aborted = true; break }
      continue
    }

    const cfg = validateConfig(def.schema, node.config)
    if (!cfg.ok) {
      steps.push(noopStep(node, 'invalid-config', current, startMs, {
        issues: cfg.issues,
        error: { code: 'invalid-config', message: `Invalid config for morphism "${node.morphismId}"` },
      }))
      if (abortOnError) { aborted = true; break }
      continue
    }

    if (def.role === 'segment') {
      const exec = await runWithAbortAndTimeout<SegmentResult>(
        signal => def.run(current, cfg.value, { ...ctx, signal }),
        ctx?.signal,
        node.timeoutMs,
      )
      if (!exec.ok) {
        steps.push(noopStep(node, exec.status, current, startMs, {
          error: { code: exec.status === 'error' ? 'execution-error' : exec.status, message: exec.message },
        }))
        if (exec.status === 'cancelled' || abortOnError) { aborted = true; break }
        continue
      }

      const checkedSpans = validateSegmentSpans(current, exec.value?.spans)
      if (!checkedSpans.ok) {
        steps.push(noopStep(node, 'invalid-spans', current, startMs, {
          spanErrors: checkedSpans.errors,
          error: { code: 'invalid-spans', message: `Morphism "${node.morphismId}" emitted invalid spans` },
        }))
        if (abortOnError) { aborted = true; break }
        continue
      }

      const segPatches: Patch[] = []
      const nextActive: SegmentSpan[] = []
      let cumulativeDelta = 0
      for (const span of checkedSpans.activeSpans) {
        const cut = validTrimCount(current.slice(span.start, span.end), span.trimEndLength)
        if (cut > 0) {
          segPatches.push({ start: span.end - cut, end: span.end, to: '', preselect: true })
        }
        const nextStart = span.start + cumulativeDelta
        const nextEnd = span.end + cumulativeDelta - cut
        if (nextEnd > nextStart) {
          nextActive.push(
            span.trimEndLength ? { start: nextStart, end: nextEnd, trimEndLength: span.trimEndLength } : { start: nextStart, end: nextEnd },
          )
        }
        cumulativeDelta -= cut
      }

      const after = segPatches.length ? applyPatches(current, segPatches) : current
      activeSpans = nextActive
      steps.push({
        nodeId: node.id,
        morphismId: node.morphismId,
        status: after !== current ? 'applied' : 'unchanged',
        before: current,
        after,
        patches: segPatches,
        segments: nextActive.map(({ start, end }) => ({ start, end })),
        meta: normalizePassageMeta(exec.value.meta),
        durationMs: Math.max(0, nowMs() - startMs),
      })
      current = after
      continue
    }

    if (activeSpans !== undefined) {
      if (activeSpans.length === 0) {
        steps.push({
          nodeId: node.id,
          morphismId: node.morphismId,
          status: 'unchanged',
          before: current,
          after: current,
          patches: [],
          meta: [],
          durationMs: Math.max(0, nowMs() - startMs),
        })
        continue
      }

      const deadlineMs = node.timeoutMs !== undefined && node.timeoutMs > 0 ? startMs + node.timeoutMs : undefined
      const liftedPatches: Patch[] = []
      const combinedMeta: PassageMeta[] = []
      const nextSpans: SegmentSpan[] = []
      let cumulativeDelta = 0
      let failed = false

      for (const span of activeSpans) {
        if (ctx?.signal?.aborted) {
          aborted = true
          steps.push(noopStep(node, 'cancelled', current, startMs))
          failed = true
          break
        }
        const remainingMs = deadlineMs !== undefined ? deadlineMs - nowMs() : undefined
        if (remainingMs !== undefined && remainingMs <= 0) {
          steps.push(noopStep(node, 'timeout', current, startMs, { error: { code: 'timeout', message: 'Timeout' } }))
          if (abortOnError) aborted = true
          failed = true
          break
        }

        const chunkText = current.slice(span.start, span.end)
        const exec = await runWithAbortAndTimeout<MorphismResult>(
          signal => def.run(chunkText, cfg.value, { ...ctx, signal }),
          ctx?.signal,
          remainingMs,
        )
        if (!exec.ok) {
          steps.push(noopStep(node, exec.status, current, startMs, {
            error: { code: exec.status === 'error' ? 'execution-error' : exec.status, message: exec.message },
          }))
          if (exec.status === 'cancelled' || abortOnError) aborted = true
          failed = true
          break
        }

        const checked = validatePatches(chunkText, exec.value?.patches)
        if (!checked.ok) {
          steps.push(noopStep(node, 'invalid-patches', current, startMs, {
            patchErrors: checked.errors,
            error: { code: 'invalid-patches', message: `Morphism "${node.morphismId}" emitted invalid patches` },
          }))
          if (abortOnError) aborted = true
          failed = true
          break
        }

        let chunkPatches = checked.patches
        if (def.role === 'rewrite' && span.trimEndLength) {
          const postCut = validTrimCount(applyPatches(chunkText, chunkPatches), span.trimEndLength)
          if (postCut > 0) chunkPatches = trimOutputTailFromPatches(chunkText, chunkPatches, postCut)
        }

        appendLiftedPatches(liftedPatches, chunkPatches, span.start)
        combinedMeta.push(...normalizePassageMeta(exec.value.meta))
        const chunkDelta = chunkPatches.reduce(
          (sum, p) => p.to !== undefined && p.preselect !== false ? sum + p.to.length - (p.end - p.start) : sum,
          0,
        )
        const nextStart = span.start + cumulativeDelta
        const nextEnd = span.end + cumulativeDelta + chunkDelta
        if (nextEnd > nextStart) {
          nextSpans.push(
            span.trimEndLength ? { start: nextStart, end: nextEnd, trimEndLength: span.trimEndLength } : { start: nextStart, end: nextEnd },
          )
        }
        cumulativeDelta += chunkDelta
      }

      if (failed) {
        if (aborted) break
        continue
      }

      const combined = validatePatches(current, liftedPatches)
      if (!combined.ok) {
        steps.push(noopStep(node, 'invalid-patches', current, startMs, {
          patchErrors: combined.errors,
          error: { code: 'invalid-patches', message: `Morphism "${node.morphismId}" emitted invalid patches` },
        }))
        if (abortOnError) { aborted = true; break }
        continue
      }

      const after = applyPatches(current, combined.patches)
      steps.push({
        nodeId: node.id,
        morphismId: node.morphismId,
        status: after !== current ? 'applied' : 'unchanged',
        before: current,
        after,
        patches: combined.patches,
        meta: combinedMeta,
        durationMs: Math.max(0, nowMs() - startMs),
      })
      current = after
      activeSpans = nextSpans
      continue
    }

    const exec = await runWithAbortAndTimeout<MorphismResult>(
      signal => def.run(current, cfg.value, { ...ctx, signal }),
      ctx?.signal,
      node.timeoutMs,
    )
    if (!exec.ok) {
      steps.push(noopStep(node, exec.status, current, startMs, {
        error: { code: exec.status === 'error' ? 'execution-error' : exec.status, message: exec.message },
      }))
      if (exec.status === 'cancelled' || abortOnError) { aborted = true; break }
      continue
    }

    const checked = validatePatches(current, exec.value?.patches)
    if (!checked.ok) {
      steps.push(noopStep(node, 'invalid-patches', current, startMs, {
        patchErrors: checked.errors,
        error: { code: 'invalid-patches', message: `Morphism "${node.morphismId}" emitted invalid patches` },
      }))
      if (abortOnError) { aborted = true; break }
      continue
    }

    const after = applyPatches(current, checked.patches)
    steps.push({
      nodeId: node.id,
      morphismId: node.morphismId,
      status: after !== current ? 'applied' : 'unchanged',
      before: current,
      after,
      patches: checked.patches,
      meta: normalizePassageMeta(exec.value.meta),
      durationMs: Math.max(0, nowMs() - startMs),
    })
    current = after
  }

  return { original, output: current, steps, aborted }
}
