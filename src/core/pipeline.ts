import type { MorphismRegistry } from './registry.js'
import { validateConfig } from './schema.js'
import type {
  AbortSignalLike,
  MorphismContext,
  MorphismResult,
  PassageMeta,
  Patch,
  PatchMeta,
  PatchValidationError,
  PipelineSpec,
  PipelineTrace,
  StepTrace,
} from './types.js'

function isSurrogateSplit(text: string, index: number): boolean {
  if (index <= 0 || index >= text.length) return false
  const prev = text.charCodeAt(index - 1)
  const next = text.charCodeAt(index)
  return prev >= 0xd800 && prev <= 0xdbff && next >= 0xdc00 && next <= 0xdfff
}

function hasAnnotationMeta(meta?: PatchMeta): boolean {
  if (!meta) return false
  return Boolean(meta.message || meta.severity || meta.advisories?.length)
}

export type PatchValidationResult =
  | { readonly ok: true; readonly patches: readonly Patch[] }
  | { readonly ok: false; readonly errors: readonly PatchValidationError[] }

/**
 * Validate and normalize one morphism's output patches against its input `text`:
 * - Integer UTF-16 bounds `0 <= start <= end <= text.length`, never splitting a surrogate pair.
 * - Sorted and non-overlapping; allows zero-width insertion adjacent to `[end, ...)` but rejects
 *   duplicate zero-width insertions at the exact same offset.
 * - Strips no-op replacements (`to === slice`) without metadata, or normalizes them into pure
 *   annotation patches (omitting `to`) when they carry advisory metadata.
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
    if (typeof start !== 'number' || typeof end !== 'number' || !Number.isInteger(start) || !Number.isInteger(end) || start > end) {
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
        errors.push({
          index: i,
          code: 'unsorted-or-overlapping',
          message: `range [${start}, ${end}) overlaps or precedes previous [${prevStart}, ${prevEnd})`,
        })
        continue
      }
      if (start === prevEnd && start === end && prevStart === prevEnd) {
        errors.push({
          index: i,
          code: 'duplicate-zero-width',
          message: `duplicate zero-width patch at offset ${start}`,
        })
        continue
      }
    }

    prevStart = start
    prevEnd = end

    if (to !== undefined && to === text.slice(start, end)) {
      if (hasAnnotationMeta(meta)) {
        normalized.push({ start, end, ...(meta !== undefined ? { meta } : {}) })
      }
      continue
    }

    if (to === undefined) {
      if (hasAnnotationMeta(meta)) {
        normalized.push({ start, end, ...(meta !== undefined ? { meta } : {}) })
      }
      continue
    }

    normalized.push({
      start,
      end,
      to,
      preselect: preselect ?? true,
      ...(meta !== undefined ? { meta } : {}),
    })
  }

  return errors.length ? { ok: false, errors } : { ok: true, patches: normalized }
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

interface ScopedSignal {
  readonly signal: AbortSignalLike
  readonly timedOut: () => boolean
  readonly dispose: () => void
}

function createScopedSignal(parent?: AbortSignalLike, timeoutMs?: number): ScopedSignal {
  let aborted = Boolean(parent?.aborted)
  let reason: unknown = parent?.reason
  let didTimeout = false
  const listeners = new Set<() => void>()
  let timer: unknown

  const trigger = (nextReason: unknown, fromTimeout = false) => {
    if (aborted) return
    aborted = true
    reason = nextReason
    didTimeout = fromTimeout
    for (const listener of [...listeners]) {
      try { listener() } catch { /* ignore listener errors */ }
    }
    listeners.clear()
  }

  const onParentAbort = () => trigger(parent?.reason ?? new Error('Aborted'), false)
  if (parent && !aborted) {
    parent.addEventListener?.('abort', onParentAbort, { once: true })
  }

  const setTimer = (globalThis as { setTimeout?: (fn: () => void, ms: number) => unknown }).setTimeout
  const clearTimer = (globalThis as { clearTimeout?: (id: unknown) => void }).clearTimeout
  if (!aborted && timeoutMs !== undefined && timeoutMs > 0 && setTimer) {
    timer = setTimer(() => trigger(new Error('Timeout'), true), timeoutMs)
  }

  const signal: AbortSignalLike = {
    get aborted() { return aborted },
    get reason() { return reason },
    addEventListener(type, listener, options) {
      if (type !== 'abort') return
      if (aborted) { listener(); return }
      const wrapped = options?.once
        ? () => { listeners.delete(wrapped); listener() }
        : listener
      listeners.add(wrapped)
    },
    removeEventListener(type, listener) {
      if (type !== 'abort') return
      listeners.delete(listener)
    },
  }

  return {
    signal,
    timedOut: () => didTimeout,
    dispose() {
      if (timer !== undefined && clearTimer) clearTimer(timer)
      parent?.removeEventListener?.('abort', onParentAbort)
      listeners.clear()
    },
  }
}

async function runWithSignal<T>(
  work: () => T | Promise<T>,
  signal: AbortSignalLike,
): Promise<T> {
  if (signal.aborted) throw signal.reason ?? new Error('Aborted')
  let onAbort: (() => void) | undefined
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason ?? new Error('Aborted'))
    signal.addEventListener?.('abort', onAbort, { once: true })
  })
  const execution = Promise.resolve().then(work)
  try {
    return await Promise.race([execution, aborted])
  } finally {
    if (onAbort) signal.removeEventListener?.('abort', onAbort)
  }
}

function normalizePassageMeta(meta: readonly PassageMeta[] | undefined): readonly PassageMeta[] {
  if (!Array.isArray(meta)) return []
  return meta.filter(item =>
    item && typeof item === 'object'
    && (item.severity === 'info' || item.severity === 'warn')
    && typeof item.message === 'string',
  )
}

/**
 * Execute a linear `PipelineSpec` over `original` using registered morphisms.
 * Always returns an immutable `PipelineTrace`.
 */
export async function runPipeline(
  original: string,
  spec: PipelineSpec,
  registry: MorphismRegistry,
  ctx?: MorphismContext,
): Promise<PipelineTrace> {
  let current = original
  const steps: StepTrace[] = []
  let aborted = false

  for (const node of spec.nodes) {
    const startMs = nowMs()
    if (ctx?.signal?.aborted) {
      aborted = true
      steps.push({
        nodeId: node.id,
        morphismId: node.morphismId,
        status: 'cancelled',
        before: current,
        after: current,
        patches: [],
        meta: [],
        durationMs: 0,
      })
      break
    }

    if (!node.enabled) {
      steps.push({
        nodeId: node.id,
        morphismId: node.morphismId,
        status: 'disabled',
        before: current,
        after: current,
        patches: [],
        meta: [],
        durationMs: 0,
      })
      continue
    }

    const policy = node.onError ?? 'skip'
    const def = registry.get(node.morphismId)
    if (!def) {
      steps.push({
        nodeId: node.id,
        morphismId: node.morphismId,
        status: 'missing',
        before: current,
        after: current,
        patches: [],
        meta: [],
        error: { code: 'missing-morphism', message: `Morphism "${node.morphismId}" is not registered` },
        durationMs: Math.max(0, nowMs() - startMs),
      })
      if (policy === 'abort') { aborted = true; break }
      continue
    }

    const configCheck = validateConfig(def.schema, node.config)
    if (!configCheck.ok) {
      steps.push({
        nodeId: node.id,
        morphismId: node.morphismId,
        status: 'invalid-config',
        before: current,
        after: current,
        patches: [],
        meta: [],
        issues: configCheck.issues,
        error: { code: 'invalid-config', message: `Invalid config for morphism "${node.morphismId}"` },
        durationMs: Math.max(0, nowMs() - startMs),
      })
      if (policy === 'abort') { aborted = true; break }
      continue
    }

    const scoped = createScopedSignal(ctx?.signal, node.timeoutMs)
    const stepCtx: MorphismContext = {
      ...ctx,
      signal: scoped.signal,
    }

    let rawResult: MorphismResult
    try {
      rawResult = await runWithSignal(() => def.run(current, configCheck.value, stepCtx), scoped.signal)
    } catch (error) {
      const durationMs = Math.max(0, nowMs() - startMs)
      const isCancelled = Boolean(ctx?.signal?.aborted)
      const isTimeout = !isCancelled && scoped.timedOut()
      scoped.dispose()
      steps.push({
        nodeId: node.id,
        morphismId: node.morphismId,
        status: isCancelled ? 'cancelled' : isTimeout ? 'timeout' : 'error',
        before: current,
        after: current,
        patches: [],
        meta: [],
        error: {
          code: isCancelled ? 'cancelled' : isTimeout ? 'timeout' : 'execution-error',
          message: error instanceof Error ? error.message : String(error),
        },
        durationMs,
      })
      if (isCancelled || policy === 'abort') { aborted = true; break }
      continue
    } finally {
      scoped.dispose()
    }

    const checked = validatePatches(current, rawResult?.patches)
    if (!checked.ok) {
      steps.push({
        nodeId: node.id,
        morphismId: node.morphismId,
        status: 'invalid-patches',
        before: current,
        after: current,
        patches: [],
        meta: [],
        patchErrors: checked.errors,
        error: { code: 'invalid-patches', message: `Morphism "${node.morphismId}" emitted invalid patches` },
        durationMs: Math.max(0, nowMs() - startMs),
      })
      if (policy === 'abort') { aborted = true; break }
      continue
    }

    const meta = normalizePassageMeta(rawResult.meta)
    const after = applyPatches(current, checked.patches)
    const changed = after !== current
    steps.push({
      nodeId: node.id,
      morphismId: node.morphismId,
      status: changed ? 'applied' : 'unchanged',
      before: current,
      after,
      patches: checked.patches,
      meta,
      durationMs: Math.max(0, nowMs() - startMs),
    })
    current = after
  }

  return { original, output: current, steps, aborted }
}
