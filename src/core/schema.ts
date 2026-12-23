import type {
  ConfigSchema,
  PipelineNodeSpec,
  PipelineSpec,
  SchemaField,
  ValidationIssue,
} from './types.js'

export type ValidationResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly issues: readonly ValidationIssue[] }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function isFieldVisible(
  field: SchemaField,
  config: Readonly<Record<string, unknown>>,
): boolean {
  const cond = field.visibleWhen
  if (!cond) return true
  const current = config[cond.field]
  if (cond.equals !== undefined && current !== cond.equals) return false
  if (cond.in !== undefined && !cond.in.includes(current as string | number | boolean)) return false
  if (cond.truthy !== undefined && Boolean(current) !== cond.truthy) return false
  return true
}

export function defaultConfigForSchema(schema: ConfigSchema): Record<string, unknown> {
  const result: Record<string, unknown> = {}
  for (const field of schema.fields) {
    if (field.type === 'stringList') result[field.key] = [...field.default]
    else if (field.type === 'ref') {
      if (field.default !== undefined) result[field.key] = field.default
    } else {
      result[field.key] = field.default
    }
  }
  return result
}

export function validateConfig(
  schema: ConfigSchema,
  raw: unknown,
  options?: { readonly unknownFields?: 'reject' | 'strip' },
): ValidationResult<Record<string, unknown>> {
  if (!isRecord(raw)) {
    return { ok: false, issues: [{ path: '', code: 'expected-object' }] }
  }
  const mode = options?.unknownFields ?? 'reject'
  const fieldsByKey = new Map(schema.fields.map(field => [field.key, field]))
  const issues: ValidationIssue[] = []
  const merged: Record<string, unknown> = {}

  if (mode === 'reject') {
    for (const key of Object.keys(raw)) {
      if (!fieldsByKey.has(key)) issues.push({ path: key, code: 'unknown-field', params: { field: key } })
    }
  }

  // First pass: populate defaults + raw values so visibility predicates see effective values.
  for (const field of schema.fields) {
    const provided = raw[field.key]
    if (provided === undefined) {
      if (field.type === 'stringList') merged[field.key] = [...field.default]
      else if (field.type !== 'ref' || field.default !== undefined) merged[field.key] = field.default
    } else {
      merged[field.key] = provided
    }
  }

  // Second pass: validate every field against its declared type and constraints.
  for (const field of schema.fields) {
    const value = merged[field.key]
    const visible = isFieldVisible(field, merged)
    if (value === undefined) {
      if (visible && field.type === 'ref' && field.required) {
        issues.push({ path: field.key, code: 'required' })
      }
      continue
    }
    if (!visible && raw[field.key] === undefined) continue

    switch (field.type) {
      case 'boolean':
        if (typeof value !== 'boolean') issues.push({ path: field.key, code: 'expected-boolean' })
        break
      case 'number':
        if (typeof value !== 'number') {
          issues.push({ path: field.key, code: 'expected-number' })
        } else if (!Number.isFinite(value)) {
          issues.push({ path: field.key, code: 'expected-finite-number' })
        } else if (visible) {
          if (field.integer && !Number.isInteger(value)) {
            issues.push({ path: field.key, code: 'expected-integer' })
          }
          if (field.min !== undefined && value < field.min) {
            issues.push({ path: field.key, code: 'number-too-small', params: { min: field.min } })
          }
          if (field.max !== undefined && value > field.max) {
            issues.push({ path: field.key, code: 'number-too-large', params: { max: field.max } })
          }
        }
        break
      case 'string':
        if (typeof value !== 'string') {
          issues.push({ path: field.key, code: 'expected-string' })
        } else if (visible) {
          if (field.required && !value.trim()) {
            issues.push({ path: field.key, code: 'required' })
          }
          if (field.minLength !== undefined && value.length < field.minLength) {
            issues.push({ path: field.key, code: 'string-too-short', params: { minLength: field.minLength } })
          }
          if (field.maxLength !== undefined && value.length > field.maxLength) {
            issues.push({ path: field.key, code: 'string-too-long', params: { maxLength: field.maxLength } })
          }
        }
        break
      case 'enum':
        if (typeof value !== 'string') {
          issues.push({ path: field.key, code: 'expected-string' })
        } else if (!field.options.some(opt => opt.value === value)) {
          issues.push({ path: field.key, code: 'invalid-enum-value', params: { value } })
        }
        break
      case 'stringList':
        if (!Array.isArray(value) || !value.every(item => typeof item === 'string')) {
          issues.push({ path: field.key, code: 'expected-string-array' })
        } else {
          if (field.maxItems !== undefined && value.length > field.maxItems) {
            issues.push({ path: field.key, code: 'too-many-items', params: { maxItems: field.maxItems } })
          }
          if (field.itemMaxLength !== undefined) {
            for (let i = 0; i < value.length; i++) {
              if (value[i].length > field.itemMaxLength) {
                issues.push({
                  path: `${field.key}[${i}]`,
                  code: 'item-too-long',
                  params: { maxLength: field.itemMaxLength },
                })
              }
            }
          }
          merged[field.key] = [...value]
        }
        break
      case 'ref':
        if (typeof value !== 'string') {
          issues.push({ path: field.key, code: 'expected-string' })
        } else if (visible && field.required && !value.trim()) {
          issues.push({ path: field.key, code: 'required' })
        }
        break
    }
  }

  return issues.length ? { ok: false, issues } : { ok: true, value: merged }
}

export function validatePipelineSpec(raw: unknown): ValidationResult<PipelineSpec> {
  if (!isRecord(raw)) {
    return { ok: false, issues: [{ path: '', code: 'expected-object' }] }
  }
  const issues: ValidationIssue[] = []
  if (raw.version !== 1) {
    issues.push({ path: 'version', code: 'invalid-version', params: { expected: 1 } })
  }
  if (!Array.isArray(raw.nodes)) {
    issues.push({ path: 'nodes', code: 'expected-array' })
    return { ok: false, issues }
  }

  const seenIds = new Set<string>()
  const nodes: PipelineNodeSpec[] = []
  for (let i = 0; i < raw.nodes.length; i++) {
    const entry = raw.nodes[i]
    const prefix = `nodes[${i}]`
    if (!isRecord(entry)) {
      issues.push({ path: prefix, code: 'expected-object' })
      continue
    }
    const { id, morphismId, enabled, config, onError, timeoutMs } = entry
    if (typeof id !== 'string' || !id.trim()) {
      issues.push({ path: `${prefix}.id`, code: 'required' })
    } else if (seenIds.has(id)) {
      issues.push({ path: `${prefix}.id`, code: 'duplicate-node-id', params: { id } })
    } else {
      seenIds.add(id)
    }
    if (typeof morphismId !== 'string' || !morphismId.trim()) {
      issues.push({ path: `${prefix}.morphismId`, code: 'required' })
    }
    if (typeof enabled !== 'boolean') {
      issues.push({ path: `${prefix}.enabled`, code: 'expected-boolean' })
    }
    if (!isRecord(config)) {
      issues.push({ path: `${prefix}.config`, code: 'expected-object' })
    }
    if (onError !== undefined && onError !== 'skip' && onError !== 'abort') {
      issues.push({ path: `${prefix}.onError`, code: 'invalid-error-policy' })
    }
    if (timeoutMs !== undefined && (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs <= 0)) {
      issues.push({ path: `${prefix}.timeoutMs`, code: 'invalid-timeout' })
    }
    if (
      typeof id === 'string' && id.trim() && typeof morphismId === 'string' && morphismId.trim()
      && typeof enabled === 'boolean' && isRecord(config)
      && (onError === undefined || onError === 'skip' || onError === 'abort')
      && (timeoutMs === undefined || (typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0))
    ) {
      nodes.push({
        id,
        morphismId,
        enabled,
        config: { ...config },
        ...(onError !== undefined ? { onError } : {}),
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      })
    }
  }

  return issues.length ? { ok: false, issues } : { ok: true, value: { version: 1, nodes } }
}

export function serializePipelineSpec(spec: PipelineSpec): string {
  return JSON.stringify(spec, null, 2)
}

export function parsePipelineSpec(json: string): ValidationResult<PipelineSpec> {
  let parsed: unknown
  try {
    parsed = JSON.parse(json)
  } catch {
    return { ok: false, issues: [{ path: '', code: 'invalid-json' }] }
  }
  return validatePipelineSpec(parsed)
}
