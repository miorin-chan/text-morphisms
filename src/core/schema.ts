import type { ConfigSchema, PipelineNodeSpec, PipelineSpec, SchemaField, ValidationIssue } from './types.js'

export type ValidationResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly issues: readonly ValidationIssue[] }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export function isFieldVisible(field: SchemaField, config: Readonly<Record<string, unknown>>): boolean {
  const cond = field.visibleWhen
  if (!cond) return true
  const current = config[cond.field]
  if (cond.equals !== undefined && current !== cond.equals) return false
  if (cond.in !== undefined && !cond.in.includes(current as string | number | boolean)) return false
  if (cond.truthy !== undefined && Boolean(current) !== cond.truthy) return false
  return true
}

/**
 * Turn typed text into a value the field accepts: whole when required and within its bounds.
 * Returns undefined for text that is not a number, so callers keep the previous value.
 */
export function parseNumberInput(
  field: Pick<Extract<SchemaField, { readonly type: 'number' }>, 'min' | 'max' | 'integer'>,
  raw: string,
): number | undefined {
  const parsed = raw.trim() === '' ? Number.NaN : Number(raw)
  if (!Number.isFinite(parsed)) return undefined
  const { min = Number.NEGATIVE_INFINITY, max = Number.POSITIVE_INFINITY, integer } = field
  return Math.min(max, Math.max(min, integer ? Math.round(parsed) : parsed))
}

export function defaultConfigForSchema(schema: ConfigSchema): Record<string, unknown> {
  const result: Record<string, unknown> = {}
  for (const field of schema.fields) {
    if (field.type === 'stringList') result[field.key] = [...field.default]
    else if (field.type !== 'ref' || field.default !== undefined) result[field.key] = field.default
  }
  return result
}

export function validateConfig(
  schema: ConfigSchema,
  raw: unknown,
  options?: { readonly unknownFields?: 'reject' | 'strip' },
): ValidationResult<Record<string, unknown>> {
  if (!isRecord(raw)) {
    return { ok: false, issues: [{ path: '', code: 'invalid-type', params: { expected: 'object' } }] }
  }
  const fieldsByKey = new Map(schema.fields.map(field => [field.key, field]))
  const issues: ValidationIssue[] = []
  const merged = defaultConfigForSchema(schema)

  for (const [key, val] of Object.entries(raw)) {
    if (!fieldsByKey.has(key)) {
      if ((options?.unknownFields ?? 'reject') === 'reject') {
        issues.push({ path: key, code: 'unknown-field', params: { field: key } })
      }
      continue
    }
    if (val !== undefined) merged[key] = val
  }

  for (const field of schema.fields) {
    const value = merged[field.key]
    const visible = isFieldVisible(field, merged)
    if (value === undefined) {
      if (visible && field.type === 'ref' && field.required) issues.push({ path: field.key, code: 'required' })
      continue
    }
    if (!visible && raw[field.key] === undefined) continue

    switch (field.type) {
      case 'boolean':
        if (typeof value !== 'boolean') issues.push({ path: field.key, code: 'invalid-type', params: { expected: 'boolean' } })
        break
      case 'number':
        if (typeof value !== 'number' || !Number.isFinite(value)) {
          issues.push({ path: field.key, code: 'invalid-type', params: { expected: 'number' } })
        } else if (visible) {
          if (field.integer && !Number.isInteger(value)) {
            issues.push({ path: field.key, code: 'invalid-type', params: { expected: 'integer' } })
          }
          if ((field.min !== undefined && value < field.min) || (field.max !== undefined && value > field.max)) {
            issues.push({
              path: field.key,
              code: 'out-of-range',
              params: { ...(field.min !== undefined ? { min: field.min } : {}), ...(field.max !== undefined ? { max: field.max } : {}) },
            })
          }
        }
        break
      case 'string':
      case 'ref':
        if (typeof value !== 'string') {
          issues.push({ path: field.key, code: 'invalid-type', params: { expected: 'string' } })
        } else if (visible) {
          if (field.required && !value.trim()) issues.push({ path: field.key, code: 'required' })
          if (field.type === 'string' && field.minLength !== undefined && value.length < field.minLength) {
            issues.push({ path: field.key, code: 'too-short', params: { min: field.minLength } })
          }
          if (field.type === 'string' && field.maxLength !== undefined && value.length > field.maxLength) {
            issues.push({ path: field.key, code: 'too-long', params: { max: field.maxLength } })
          }
        }
        break
      case 'enum':
        if (typeof value !== 'string') {
          issues.push({ path: field.key, code: 'invalid-type', params: { expected: 'string' } })
        } else if (!field.options.some(opt => opt.value === value)) {
          issues.push({ path: field.key, code: 'invalid-enum', params: { value } })
        }
        break
      case 'stringList':
        if (!Array.isArray(value) || !value.every(item => typeof item === 'string')) {
          issues.push({ path: field.key, code: 'invalid-type', params: { expected: 'string[]' } })
        } else {
          if (field.maxItems !== undefined && value.length > field.maxItems) {
            issues.push({ path: field.key, code: 'too-long', params: { max: field.maxItems } })
          }
          if (field.itemMaxLength !== undefined) {
            for (let i = 0; i < value.length; i++) {
              if (value[i].length > field.itemMaxLength) {
                issues.push({ path: `${field.key}[${i}]`, code: 'too-long', params: { max: field.itemMaxLength } })
              }
            }
          }
          merged[field.key] = [...value]
        }
        break
    }
  }

  return issues.length ? { ok: false, issues } : { ok: true, value: merged }
}

export function validatePipelineSpec(raw: unknown): ValidationResult<PipelineSpec> {
  if (!isRecord(raw)) {
    return { ok: false, issues: [{ path: '', code: 'invalid-type', params: { expected: 'object' } }] }
  }
  const issues: ValidationIssue[] = []
  if (raw.version !== 1) issues.push({ path: 'version', code: 'invalid-version', params: { expected: 1 } })
  if (!Array.isArray(raw.nodes)) {
    issues.push({ path: 'nodes', code: 'invalid-type', params: { expected: 'array' } })
    return { ok: false, issues }
  }

  const seenIds = new Set<string>()
  const nodes: PipelineNodeSpec[] = []
  for (let i = 0; i < raw.nodes.length; i++) {
    const entry = raw.nodes[i]
    const prefix = `nodes[${i}]`
    if (!isRecord(entry)) {
      issues.push({ path: prefix, code: 'invalid-type', params: { expected: 'object' } })
      continue
    }
    const before = issues.length
    const { id, morphismId, enabled, config, onError, timeoutMs } = entry
    if (typeof id !== 'string' || !id.trim()) issues.push({ path: `${prefix}.id`, code: 'required' })
    else if (seenIds.has(id)) issues.push({ path: `${prefix}.id`, code: 'duplicate-node-id', params: { id } })
    else seenIds.add(id)
    if (typeof morphismId !== 'string' || !morphismId.trim()) issues.push({ path: `${prefix}.morphismId`, code: 'required' })
    if (typeof enabled !== 'boolean') issues.push({ path: `${prefix}.enabled`, code: 'invalid-type', params: { expected: 'boolean' } })
    if (!isRecord(config)) issues.push({ path: `${prefix}.config`, code: 'invalid-type', params: { expected: 'object' } })
    if (onError !== undefined && onError !== 'skip' && onError !== 'abort') {
      issues.push({ path: `${prefix}.onError`, code: 'invalid-enum', params: { value: String(onError) } })
    }
    if (timeoutMs !== undefined && (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs <= 0)) {
      issues.push({ path: `${prefix}.timeoutMs`, code: 'out-of-range', params: { min: 1 } })
    }
    if (issues.length === before) {
      nodes.push({
        id: id as string,
        morphismId: morphismId as string,
        enabled: enabled as boolean,
        config: { ...(config as Record<string, unknown>) },
        ...(onError !== undefined ? { onError: onError as 'skip' | 'abort' } : {}),
        ...(timeoutMs !== undefined ? { timeoutMs: timeoutMs as number } : {}),
      })
    }
  }

  return issues.length ? { ok: false, issues } : { ok: true, value: { version: 1, nodes } }
}

export const serializePipelineSpec = (spec: PipelineSpec): string => JSON.stringify(spec, null, 2)

export function parsePipelineSpec(json: string): ValidationResult<PipelineSpec> {
  try {
    return validatePipelineSpec(JSON.parse(json))
  } catch {
    return { ok: false, issues: [{ path: '', code: 'invalid-json' }] }
  }
}
