/** Core domain types for `@miorin/text-morphisms` (zero Node, DOM, React, or host dependencies). */

export interface AbortSignalLike {
  readonly aborted: boolean
  readonly reason?: unknown
  addEventListener?(type: 'abort', listener: () => void, options?: { readonly once?: boolean }): void
  removeEventListener?(type: 'abort', listener: () => void): void
}

export interface MorphismContext {
  readonly signal?: AbortSignalLike
  readonly resolveRef?: (kind: string, id: string) => unknown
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
  readonly advisories?: readonly PatchAdvisory[]
  readonly detail?: Readonly<Record<string, string | number | boolean>>
}

export interface Patch {
  /** UTF-16 half-open coordinates `0 <= start <= end <= text.length`, never splitting a surrogate pair. */
  readonly start: number
  readonly end: number
  /** Replacement text (`""` deletes); omit for a pure span annotation that leaves text untouched. */
  readonly to?: string
  /** Applies to rewrites (`to !== undefined`); defaults to `true` (happy path). */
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

export interface TextSpan {
  /** Non-empty UTF-16 half-open coordinates `0 <= start < end <= text.length`, never splitting a surrogate pair. */
  readonly start: number
  readonly end: number
}

export interface SegmentSpan extends TextSpan {
  /**
   * Optional deterministic hook returning how many trailing UTF-16 code units
   * should be mechanically stripped from the end of this span's text (at
   * segmentation time and after any downstream chunked rewrite).
   */
  readonly trimEndLength?: (spanText: string) => number
}

export interface SegmentResult {
  readonly spans: readonly SegmentSpan[]
  readonly meta?: readonly PassageMeta[]
}

export type TextSegmenter<Config = unknown> = (
  text: string,
  config: Config,
  ctx?: MorphismContext,
) => SegmentResult | Promise<SegmentResult>

export type MorphismRole = 'rewrite' | 'validate' | 'segment'
export type MorphismExecution = 'local-deterministic' | 'model' | 'async'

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

export interface EnumSchemaOption {
  readonly value: string
  readonly label: string
}

export type BooleanSchemaField = SchemaFieldBase & { readonly type: 'boolean'; readonly default: boolean }
export type NumberSchemaField = SchemaFieldBase & {
  readonly type: 'number'; readonly default: number; readonly min?: number; readonly max?: number; readonly integer?: boolean
}
export type StringSchemaField = SchemaFieldBase & {
  readonly type: 'string'; readonly default: string; readonly required?: boolean; readonly minLength?: number; readonly maxLength?: number; readonly placeholder?: string
}
export type EnumSchemaField = SchemaFieldBase & {
  readonly type: 'enum'; readonly default: string; readonly options: readonly EnumSchemaOption[]
}
export type StringListSchemaField = SchemaFieldBase & {
  readonly type: 'stringList'; readonly default: readonly string[]; readonly maxItems?: number; readonly itemMaxLength?: number
}
export type RefSchemaField = SchemaFieldBase & {
  readonly type: 'ref'; readonly refKind: string; readonly default?: string; readonly required?: boolean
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
  | 'invalid-type'
  | 'required'
  | 'unknown-field'
  | 'invalid-version'
  | 'duplicate-node-id'
  | 'missing-morphism'
  | 'max-instances'
  | 'invalid-enum'
  | 'out-of-range'
  | 'too-short'
  | 'too-long'
  | 'invalid-json'

export interface ValidationIssue {
  readonly path: string
  readonly code: ValidationErrorCode
  readonly params?: Readonly<Record<string, string | number | boolean>>
}

interface MorphismDefinitionBase<Config = Record<string, unknown>> {
  readonly id: string
  readonly label: string
  readonly description?: string
  readonly execution: MorphismExecution
  /** Maximum number of nodes of this kind, including disabled nodes. Omit for unlimited reuse. */
  readonly maxInstances?: number
  readonly schema: ConfigSchema
  readonly defaultConfig: Config
}

export interface PatchMorphismDefinition<Config = Record<string, unknown>> extends MorphismDefinitionBase<Config> {
  readonly role: 'rewrite' | 'validate'
  readonly run: TextMorphism<Config>
}

export interface SegmentMorphismDefinition<Config = Record<string, unknown>> extends MorphismDefinitionBase<Config> {
  readonly role: 'segment'
  readonly run: TextSegmenter<Config>
}

export type MorphismDefinition<Config = Record<string, unknown>> =
  | PatchMorphismDefinition<Config>
  | SegmentMorphismDefinition<Config>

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

export type SpanErrorCode =
  | 'invalid-span-array'
  | 'invalid-span'
  | 'invalid-range'
  | 'out-of-bounds'
  | 'surrogate-split'
  | 'unsorted-or-overlapping'

export interface SpanValidationError {
  readonly index: number
  readonly code: SpanErrorCode
  readonly message: string
}

export type StepStatus =
  | 'applied'
  | 'unchanged'
  | 'disabled'
  | 'missing'
  | 'invalid-config'
  | 'invalid-patches'
  | 'invalid-spans'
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
  readonly segments?: readonly TextSpan[]
  readonly issues?: readonly ValidationIssue[]
  readonly patchErrors?: readonly PatchValidationError[]
  readonly spanErrors?: readonly SpanValidationError[]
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
  readonly start: number
  readonly end: number
  readonly origStart: number
  readonly origEnd: number
  readonly originalText: string
  readonly finalText: string
  readonly steps: readonly ReviewStepSnapshot[]
  readonly activeStepIndex: number
  readonly provenance: readonly ReviewProvenance[]
  readonly advisories: readonly PatchAdvisory[]
}

export interface ReviewSuggestionItem {
  readonly kind: 'suggestion'
  readonly id: string
  readonly start: number
  readonly end: number
  readonly from: string
  readonly to: string
  readonly nodeId: string
  readonly morphismId: string
  readonly meta?: PatchMeta
  readonly advisories: readonly PatchAdvisory[]
  readonly superseded: boolean
  readonly supersededByNodeId?: string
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

export interface ReviewInlineSpan {
  readonly kind: 'plain' | 'edit' | 'suggestion' | 'annotation'
  readonly start: number
  readonly end: number
  readonly id?: string
}

export interface ReviewState {
  readonly original: string
  readonly finalOutput: string
  readonly edits: readonly ReviewEditItem[]
  readonly suggestions: readonly ReviewSuggestionItem[]
  readonly annotations: readonly ReviewAnnotationItem[]
  readonly passageNotes: readonly ReviewPassageNote[]
}
