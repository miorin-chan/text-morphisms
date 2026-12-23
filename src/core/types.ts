/**
 * Core domain types for `@miorin/text-morphisms`.
 *
 * Strictly environment-agnostic (zero Node, DOM, React, or host dependencies).
 */

/** Minimal structural AbortSignal subset compatible with both Web and Node AbortSignal. */
export interface AbortSignalLike {
  readonly aborted: boolean
  readonly reason?: unknown
  addEventListener?(type: 'abort', listener: () => void, options?: { readonly once?: boolean }): void
  removeEventListener?(type: 'abort', listener: () => void): void
}

export interface MorphismContext {
  readonly signal?: AbortSignalLike
  /** Resolve an external asset referenced by a `ref` schema field in the current host scope. */
  readonly resolveRef?: (kind: string, id: string) => unknown
  /** Optional read-only scope identifier (e.g. workspace ID) for caller caching or diagnostics. */
  readonly scopeId?: string | null
}

export type MetaSeverity = 'info' | 'warn'

export interface PatchAdvisory {
  readonly severity: MetaSeverity
  readonly code?: string
  readonly message: string
}

export interface PatchMeta {
  readonly source?: string
  readonly ruleKey?: string
  readonly severity?: MetaSeverity
  readonly message?: string
  /** Optional list of advisories when one edit triggers multiple warnings (e.g. negation + number). */
  readonly advisories?: readonly PatchAdvisory[]
  readonly detail?: Readonly<Record<string, string | number | boolean>>
}

export interface Patch {
  /** UTF-16 half-open coordinates: `0 <= start <= end <= text.length`, never splitting a surrogate pair. */
  readonly start: number
  readonly end: number
  /**
   * Replacement text:
   * - Present (`string`, including `""` for deletion): text rewrite.
   * - Omitted (`undefined`): pure span annotation that leaves text untouched.
   */
  readonly to?: string
  /** Applies to rewrites (`to !== undefined`). Defaults to `true` (happy path). */
  readonly preselect?: boolean
  readonly meta?: PatchMeta
}

export interface PassageMeta {
  readonly severity: MetaSeverity
  readonly code?: string
  readonly message: string
}

export interface MorphismResult {
  readonly patches: readonly Patch[]
  readonly meta?: readonly PassageMeta[]
}

export type TextMorphism<Config = unknown> = (
  text: string,
  config: Config,
  ctx?: MorphismContext,
) => MorphismResult | Promise<MorphismResult>

export type MorphismRole = 'rewrite' | 'validate'
export type MorphismExecution = 'local-deterministic' | 'model' | 'async'

/** Pure-data visibility predicate evaluated without code execution or string expressions. */
export interface SchemaVisibleWhen {
  readonly field: string
  readonly equals?: string | number | boolean
  readonly in?: readonly (string | number | boolean)[]
  readonly truthy?: boolean
}

interface SchemaFieldBase {
  readonly key: string
  readonly label: string
  readonly description?: string
  readonly visibleWhen?: SchemaVisibleWhen
}

export interface BooleanSchemaField extends SchemaFieldBase {
  readonly type: 'boolean'
  readonly default: boolean
}

export interface NumberSchemaField extends SchemaFieldBase {
  readonly type: 'number'
  readonly default: number
  readonly min?: number
  readonly max?: number
  readonly integer?: boolean
}

export interface StringSchemaField extends SchemaFieldBase {
  readonly type: 'string'
  readonly default: string
  readonly required?: boolean
  readonly minLength?: number
  readonly maxLength?: number
  readonly placeholder?: string
}

export interface EnumSchemaOption {
  readonly value: string
  readonly label: string
}

export interface EnumSchemaField extends SchemaFieldBase {
  readonly type: 'enum'
  readonly default: string
  readonly options: readonly EnumSchemaOption[]
}

export interface StringListSchemaField extends SchemaFieldBase {
  readonly type: 'stringList'
  readonly default: readonly string[]
  readonly maxItems?: number
  readonly itemMaxLength?: number
}

export interface RefSchemaField extends SchemaFieldBase {
  readonly type: 'ref'
  readonly refKind: string
  readonly default?: string
  readonly required?: boolean
}

export type SchemaField =
  | BooleanSchemaField
  | NumberSchemaField
  | StringSchemaField
  | EnumSchemaField
  | StringListSchemaField
  | RefSchemaField

export interface ConfigSchema {
  readonly fields: readonly SchemaField[]
}

export type ValidationErrorCode =
  | 'expected-object'
  | 'expected-array'
  | 'expected-boolean'
  | 'expected-number'
  | 'expected-finite-number'
  | 'expected-integer'
  | 'expected-string'
  | 'expected-string-array'
  | 'required'
  | 'unknown-field'
  | 'invalid-version'
  | 'duplicate-node-id'
  | 'invalid-enum-value'
  | 'number-too-small'
  | 'number-too-large'
  | 'string-too-short'
  | 'string-too-long'
  | 'too-many-items'
  | 'item-too-long'
  | 'invalid-error-policy'
  | 'invalid-timeout'
  | 'invalid-json'

export interface ValidationIssue {
  readonly path: string
  readonly code: ValidationErrorCode
  readonly params?: Readonly<Record<string, string | number | boolean>>
}

export interface MorphismDefinition<Config = Record<string, unknown>> {
  readonly id: string
  readonly label: string
  readonly description?: string
  readonly role: MorphismRole
  readonly execution: MorphismExecution
  readonly schema: ConfigSchema
  readonly defaultConfig: Config
  readonly run: TextMorphism<Config>
}

export type NodeErrorPolicy = 'skip' | 'abort'

export interface PipelineNodeSpec {
  readonly id: string
  readonly morphismId: string
  readonly enabled: boolean
  readonly config: Readonly<Record<string, unknown>>
  readonly onError?: NodeErrorPolicy
  readonly timeoutMs?: number
}

export interface PipelineSpec {
  readonly version: 1
  readonly nodes: readonly PipelineNodeSpec[]
}

export type PatchErrorCode =
  | 'invalid-patch-array'
  | 'invalid-patch'
  | 'invalid-range'
  | 'out-of-bounds'
  | 'surrogate-split'
  | 'unsorted-or-overlapping'
  | 'duplicate-zero-width'
  | 'invalid-replacement'
  | 'invalid-preselect'

export interface PatchValidationError {
  readonly index: number
  readonly code: PatchErrorCode
  readonly message: string
}

export type StepStatus =
  | 'applied'
  | 'unchanged'
  | 'disabled'
  | 'missing'
  | 'invalid-config'
  | 'invalid-patches'
  | 'timeout'
  | 'cancelled'
  | 'error'

export interface StepError {
  readonly code: string
  readonly message: string
}

export interface StepTrace {
  readonly nodeId: string
  readonly morphismId: string
  readonly status: StepStatus
  readonly before: string
  readonly after: string
  readonly patches: readonly Patch[]
  readonly meta: readonly PassageMeta[]
  readonly issues?: readonly ValidationIssue[]
  readonly patchErrors?: readonly PatchValidationError[]
  readonly error?: StepError
  readonly durationMs: number
}

export interface PipelineTrace {
  readonly original: string
  readonly output: string
  readonly steps: readonly StepTrace[]
  readonly aborted: boolean
}

export interface ReviewStepSnapshot {
  /** `0` is the original text before any edit touched this span; `1..n` are post-step snapshots. */
  readonly stepIndex: number
  readonly nodeId: string | null
  readonly morphismId: string | null
  readonly text: string
}

export interface ReviewProvenance {
  readonly nodeId: string
  readonly morphismId: string
  readonly meta?: PatchMeta
}

export interface ReviewEditItem {
  readonly kind: 'edit'
  readonly id: string
  /** Coordinates in the pipeline's final output string (`trace.output`). */
  readonly start: number
  readonly end: number
  /** Coordinates in the pipeline's initial input string (`trace.original`). */
  readonly origStart: number
  readonly origEnd: number
  readonly originalText: string
  readonly finalText: string
  /** Ordered snapshots allowing step-by-step rollback (`0` = original, `steps.length - 1` = final). */
  readonly steps: readonly ReviewStepSnapshot[]
  /** Currently selected snapshot index in `steps`. Starts at `steps.length - 1` for active edits. */
  readonly activeStepIndex: number
  readonly provenance: readonly ReviewProvenance[]
  readonly advisories: readonly PatchAdvisory[]
}

export interface ReviewSuggestionItem {
  readonly kind: 'suggestion'
  readonly id: string
  /** Coordinates in `trace.output` when not superseded. */
  readonly start: number
  readonly end: number
  readonly from: string
  readonly to: string
  readonly nodeId: string
  readonly morphismId: string
  readonly meta?: PatchMeta
  readonly advisories: readonly PatchAdvisory[]
  /** True when a downstream active edit overwrote this suggestion's span. */
  readonly superseded: boolean
  readonly supersededByNodeId?: string
  /** Shared by mutually exclusive overlapping `preselect: false` suggestions. */
  readonly conflictGroupId?: string
  readonly enabled: boolean
}

export interface ReviewAnnotationItem {
  readonly id: string
  readonly start: number
  readonly end: number
  readonly excerpt: string
  readonly nodeId: string
  readonly morphismId: string
  readonly advisories: readonly PatchAdvisory[]
}

export interface ReviewPassageNote {
  readonly nodeId: string
  readonly morphismId: string
  readonly meta: PassageMeta
}

export interface ReviewState {
  readonly original: string
  readonly finalOutput: string
  readonly edits: readonly ReviewEditItem[]
  readonly suggestions: readonly ReviewSuggestionItem[]
  readonly annotations: readonly ReviewAnnotationItem[]
  readonly passageNotes: readonly ReviewPassageNote[]
}
