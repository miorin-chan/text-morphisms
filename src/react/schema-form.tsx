import * as React from 'react'
import { isFieldVisible, parseNumberInput } from '../core/schema.js'
import type { ConfigSchema, SchemaField, ValidationIssue } from '../core/types.js'
import { formatValidationIssue, resolveMessages, type MorphismsLocale, type MorphismsMessages } from './messages.js'
import { useMorphismsPrimitives, type PrimitiveInputProps, type PrimitiveSelectOption } from './primitives.js'

export interface SchemaConfigFormProps {
  readonly schema: ConfigSchema
  readonly value: Readonly<Record<string, unknown>>
  readonly onChange: (next: Record<string, unknown>) => void
  readonly issues?: readonly ValidationIssue[]
  readonly resolveRefOptions?: (refKind: string) => readonly PrimitiveSelectOption[]
  readonly disabled?: boolean
  readonly locale?: MorphismsLocale
  readonly messages?: Partial<MorphismsMessages>
}

/**
 * An input that keeps typed text to itself until editing ends.
 * Hosts often save on every change, so a half-typed value must not leave the field.
 */
function DraftInput({ value, onCommit, ...rest }: Omit<PrimitiveInputProps, 'onChange' | 'onCommit'> & {
  readonly onCommit: (raw: string) => void
}) {
  const { Input } = useMorphismsPrimitives()
  const [draft, setDraft] = React.useState<string>()
  return (
    <Input
      {...rest}
      value={draft ?? value}
      onChange={setDraft}
      onCommit={() => {
        if (draft === undefined) return
        setDraft(undefined)
        if (draft !== value) onCommit(draft)
      }}
    />
  )
}

function StringListEditor({
  field,
  items,
  disabled,
  messages,
  onChange,
}: {
  readonly field: Extract<SchemaField, { readonly type: 'stringList' }>
  readonly items: readonly string[]
  readonly disabled?: boolean
  readonly messages: MorphismsMessages
  readonly onChange: (next: readonly string[]) => void
}) {
  const { Button, Input } = useMorphismsPrimitives()
  const [draft, setDraft] = React.useState('')

  const add = () => {
    const trimmed = draft.trim()
    if (!trimmed) return
    onChange([...items, trimmed])
    setDraft('')
  }

  return (
    <div className="tm-string-list" data-field={field.key}>
      <div className="tm-string-list-items">
        {items.map((item, idx) => (
          <span key={`${idx}-${item}`} className="tm-string-list-chip">
            <span>{item}</span>
            {!disabled && (
              <Button
                size="sm"
                variant="ghost"
                aria-label={`${messages.removeListItem}: ${item}`}
                onClick={() => onChange(items.filter((_, i) => i !== idx))}
              >
                ×
              </Button>
            )}
          </span>
        ))}
      </div>
      {!disabled && (
        <div className="tm-string-list-add">
          <Input
            value={draft}
            onChange={setDraft}
            placeholder={messages.listItemPlaceholder}
            aria-label={field.label}
          />
          <Button size="sm" variant="secondary" disabled={!draft.trim()} onClick={add}>
            {messages.addListItem}
          </Button>
        </div>
      )}
    </div>
  )
}

export function SchemaConfigForm({
  schema,
  value,
  onChange,
  issues = [],
  resolveRefOptions,
  disabled,
  locale = 'en',
  messages: overrides,
}: SchemaConfigFormProps) {
  const { Select, Switch } = useMorphismsPrimitives()
  const messages = React.useMemo(() => resolveMessages(locale, overrides), [locale, overrides])
  const baseId = React.useId()

  const setField = (key: string, nextValue: unknown) => {
    onChange({ ...value, [key]: nextValue })
  }

  const visibleFields = schema.fields.filter(field => isFieldVisible(field, value))
  if (!visibleFields.length) return null

  return (
    <div className="tm-schema-form">
      {visibleFields.map(field => {
        const fieldId = `${baseId}-${field.key}`
        const fieldIssues = issues.filter(issue => issue.path === field.key || issue.path.startsWith(`${field.key}[`))
        const current = value[field.key]

        return (
          <div key={field.key} className="tm-field" data-field-key={field.key} data-field-type={field.type}>
            <div className="tm-field-copy">
              <label htmlFor={fieldId}>{field.label}</label>
              {field.description && <small className="tm-field-desc">{field.description}</small>}
              {fieldIssues.map((issue, idx) => (
                <div key={`${issue.code}-${idx}`} className="tm-field-error" role="alert">
                  {formatValidationIssue(issue, messages)}
                </div>
              ))}
            </div>
            <div className="tm-field-control">
              {field.type === 'boolean' && (
                <Switch
                  id={fieldId}
                  label={field.label}
                  checked={typeof current === 'boolean' ? current : field.default}
                  disabled={disabled}
                  onChange={checked => setField(field.key, checked)}
                />
              )}
              {field.type === 'number' && (
                <DraftInput
                  id={fieldId}
                  type="number"
                  aria-label={field.label}
                  disabled={disabled}
                  min={field.min}
                  max={field.max}
                  value={String(typeof current === 'number' ? current : field.default)}
                  onCommit={raw => {
                    const next = parseNumberInput(field, raw)
                    if (next !== undefined && next !== current) setField(field.key, next)
                  }}
                />
              )}
              {field.type === 'string' && (
                <DraftInput
                  id={fieldId}
                  type="text"
                  aria-label={field.label}
                  disabled={disabled}
                  placeholder={field.placeholder}
                  value={typeof current === 'string' ? current : field.default}
                  onCommit={raw => setField(field.key, raw)}
                />
              )}
              {field.type === 'enum' && (
                <Select
                  id={fieldId}
                  aria-label={field.label}
                  disabled={disabled}
                  value={typeof current === 'string' ? current : field.default}
                  options={field.options}
                  onChange={next => setField(field.key, next)}
                />
              )}
              {field.type === 'stringList' && (
                <StringListEditor
                  field={field}
                  items={Array.isArray(current) ? current.filter((x): x is string => typeof x === 'string') : field.default}
                  disabled={disabled}
                  messages={messages}
                  onChange={next => setField(field.key, next)}
                />
              )}
              {field.type === 'ref' && (() => {
                const options = resolveRefOptions?.(field.refKind) ?? []
                const strVal = typeof current === 'string' ? current : (field.default ?? '')
                return options.length > 0 ? (
                  <Select
                    id={fieldId}
                    aria-label={field.label}
                    disabled={disabled}
                    value={strVal}
                    options={options}
                    placeholder={messages.selectPlaceholder}
                    onChange={next => setField(field.key, next || undefined)}
                  />
                ) : (
                  <DraftInput
                    id={fieldId}
                    aria-label={field.label}
                    disabled={disabled}
                    value={strVal}
                    placeholder={field.refKind}
                    onCommit={next => setField(field.key, next || undefined)}
                  />
                )
              })()}
            </div>
          </div>
        )
      })}
    </div>
  )
}
