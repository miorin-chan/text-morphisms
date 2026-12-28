import * as React from 'react'

export interface PrimitiveButtonProps {
  readonly children: React.ReactNode
  readonly variant?: 'primary' | 'secondary' | 'ghost' | 'danger'
  readonly size?: 'sm' | 'md'
  readonly disabled?: boolean
  readonly onClick?: () => void
  readonly title?: string
  readonly 'aria-label'?: string
  readonly 'aria-pressed'?: boolean
  readonly className?: string
  readonly type?: 'button' | 'submit'
}

export interface PrimitiveSwitchProps {
  readonly checked: boolean
  readonly onChange: (checked: boolean) => void
  readonly label: string
  readonly disabled?: boolean
  readonly id?: string
}

export interface PrimitiveInputProps {
  readonly value: string
  readonly onChange: (value: string) => void
  /** Called when editing ends: the input loses focus or the user presses Enter. */
  readonly onCommit?: () => void
  readonly placeholder?: string
  readonly type?: 'text' | 'number'
  readonly min?: number
  readonly max?: number
  readonly disabled?: boolean
  readonly id?: string
  readonly 'aria-label'?: string
}

export interface PrimitiveSelectOption {
  readonly value: string
  readonly label: string
}

export interface PrimitiveSelectProps {
  readonly value: string
  readonly onChange: (value: string) => void
  readonly options: readonly PrimitiveSelectOption[]
  readonly placeholder?: string
  readonly disabled?: boolean
  readonly id?: string
  readonly 'aria-label'?: string
}

export interface PrimitiveAction {
  readonly id: string
  readonly label: string
  readonly disabled?: boolean
  readonly danger?: boolean
}

/** A menu whose choices run at once, unlike `Select`, which holds a value. */
export interface PrimitiveActionMenuProps {
  /** `add` shows its label on the trigger. `more` is a compact trigger that only assistive technology names. */
  readonly kind: 'add' | 'more'
  readonly label: string
  readonly actions: readonly PrimitiveAction[]
  readonly onSelect: (id: string) => void
}

export interface PrimitiveBadgeProps {
  readonly children: React.ReactNode
  readonly tone?: 'neutral' | 'accent' | 'warn' | 'muted'
}

export interface MorphismsPrimitives {
  readonly Button: React.ComponentType<PrimitiveButtonProps>
  readonly Switch: React.ComponentType<PrimitiveSwitchProps>
  readonly Input: React.ComponentType<PrimitiveInputProps>
  readonly Select: React.ComponentType<PrimitiveSelectProps>
  readonly ActionMenu: React.ComponentType<PrimitiveActionMenuProps>
  readonly Badge: React.ComponentType<PrimitiveBadgeProps>
}

function DefaultButton({
  children,
  variant = 'secondary',
  size = 'sm',
  disabled,
  onClick,
  title,
  className,
  type = 'button',
  ...aria
}: PrimitiveButtonProps) {
  const cls = ['tm-btn', `tm-btn--${variant}`, `tm-btn--${size}`, className].filter(Boolean).join(' ')
  return (
    <button type={type} className={cls} disabled={disabled} onClick={onClick} title={title} {...aria}>
      {children}
    </button>
  )
}

function DefaultSwitch({ checked, onChange, label, disabled, id }: PrimitiveSwitchProps) {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      className={`tm-switch ${checked ? 'tm-switch--on' : 'tm-switch--off'}`}
      onClick={() => onChange(!checked)}
    >
      <span className="tm-switch-thumb" aria-hidden="true" />
    </button>
  )
}

function DefaultInput({
  value, onChange, onCommit, placeholder, type = 'text', min, max, disabled, id, 'aria-label': ariaLabel,
}: PrimitiveInputProps) {
  return (
    <input
      id={id}
      type={type}
      className="tm-input"
      value={value}
      placeholder={placeholder}
      min={min}
      max={max}
      disabled={disabled}
      aria-label={ariaLabel}
      onChange={event => onChange(event.target.value)}
      onBlur={onCommit}
      onKeyDown={event => {
        if (event.key === 'Enter' && !event.nativeEvent.isComposing) onCommit?.()
      }}
    />
  )
}

function DefaultSelect({ value, onChange, options, placeholder, disabled, id, 'aria-label': ariaLabel }: PrimitiveSelectProps) {
  return (
    <select
      id={id}
      className="tm-select"
      value={value}
      disabled={disabled}
      aria-label={ariaLabel}
      onChange={event => onChange(event.target.value)}
    >
      {placeholder !== undefined && <option value="">{placeholder}</option>}
      {options.map(option => (
        <option key={option.value} value={option.value}>{option.label}</option>
      ))}
    </select>
  )
}

function DefaultActionMenu({ kind, label, actions, onSelect }: PrimitiveActionMenuProps) {
  return (
    <select
      className={`tm-action-menu tm-action-menu--${kind}`}
      value=""
      aria-label={label}
      onChange={event => onSelect(event.target.value)}
    >
      <option value="" disabled hidden>{kind === 'add' ? label : '⋯'}</option>
      {actions.map(action => (
        <option key={action.id} value={action.id} disabled={action.disabled}>{action.label}</option>
      ))}
    </select>
  )
}

function DefaultBadge({ children, tone = 'neutral' }: PrimitiveBadgeProps) {
  return <span className={`tm-badge tm-badge--${tone}`}>{children}</span>
}

export const DEFAULT_MORPHISMS_PRIMITIVES: MorphismsPrimitives = {
  Button: DefaultButton,
  Switch: DefaultSwitch,
  Input: DefaultInput,
  Select: DefaultSelect,
  ActionMenu: DefaultActionMenu,
  Badge: DefaultBadge,
}

const PrimitivesContext = React.createContext<MorphismsPrimitives>(DEFAULT_MORPHISMS_PRIMITIVES)

export function MorphismsPrimitivesProvider({
  primitives,
  children,
}: {
  readonly primitives: Partial<MorphismsPrimitives>
  readonly children?: React.ReactNode
}) {
  const parent = React.useContext(PrimitivesContext)
  const merged = React.useMemo<MorphismsPrimitives>(
    () => ({ ...parent, ...primitives }),
    [parent, primitives],
  )
  return <PrimitivesContext.Provider value={merged}>{children}</PrimitivesContext.Provider>
}

export function useMorphismsPrimitives(): MorphismsPrimitives {
  return React.useContext(PrimitivesContext)
}

export const MORPHISMS_DEFAULT_CSS = `
.tm-pipeline,.tm-review{display:flex;flex-direction:column;gap:12px;font-family:inherit}
.tm-pipeline-track{display:flex;flex-direction:column;gap:8px;list-style:none;margin:0;padding:0}
.tm-node-card{border:1px solid currentColor;border-color:color-mix(in srgb,currentColor 18%,transparent);border-radius:10px;padding:10px 12px;display:flex;flex-direction:column;gap:8px}
.tm-node-card[data-enabled="false"]{opacity:.65}
.tm-node-header{display:flex;align-items:flex-start;gap:8px}
.tm-node-copy{flex:1;min-width:0;display:flex;flex-direction:column;gap:4px}
.tm-node-title{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-weight:600}
.tm-node-toggle{display:inline-flex;align-items:center;gap:4px;padding:0;border:0;background:none;color:inherit;font:inherit;text-align:start;cursor:pointer}
.tm-node-chevron{flex:none}
.tm-node-toggle[aria-expanded="true"] .tm-node-chevron{transform:rotate(90deg)}
.tm-node-actions{display:flex;align-items:center;gap:6px;flex:none}
.tm-schema-form{display:flex;flex-direction:column;gap:10px;padding-top:8px;border-top:1px solid color-mix(in srgb,currentColor 12%,transparent)}
.tm-field{display:flex;align-items:center;justify-content:space-between;gap:8px 12px}
.tm-field[data-field-type="stringList"]{flex-direction:column;align-items:stretch}
.tm-field-copy{display:flex;flex-direction:column;gap:2px;min-width:0}
.tm-field-control{flex:none;max-width:100%}
.tm-field-error{color:#c92a2a;font-size:12px}
.tm-badge{display:inline-flex;align-items:center;padding:1px 7px;border-radius:999px;corner-shape:round;font-size:11px;font-weight:500;border:1px solid color-mix(in srgb,currentColor 20%,transparent)}
.tm-badge--warn{color:#b45309;border-color:currentColor}
.tm-review-inline{padding:10px 12px;border-radius:10px;border:1px solid color-mix(in srgb,currentColor 16%,transparent);line-height:1.6;white-space:pre-wrap}
.tm-review-edit{border-radius:4px;padding:0 3px;cursor:pointer;border:1px solid color-mix(in srgb,#16a34a 45%,transparent);background:color-mix(in srgb,#16a34a 14%,transparent)}
.tm-review-edit[data-reverted="true"]{border-color:color-mix(in srgb,currentColor 25%,transparent);background:transparent;text-decoration:underline dotted}
.tm-review-del{text-decoration:line-through;opacity:.65;margin-right:3px}
.tm-review-list{display:flex;flex-direction:column;gap:8px}
.tm-review-item{border:1px solid color-mix(in srgb,currentColor 16%,transparent);border-radius:8px;padding:8px 10px;display:flex;flex-direction:column;gap:6px}
.tm-review-steps{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
`
