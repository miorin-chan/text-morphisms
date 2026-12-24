import * as React from 'react'
import { inspectInstances, type MorphismRegistry } from '../core/registry.js'
import { defaultConfigForSchema, validateConfig } from '../core/schema.js'
import type { PipelineNodeSpec, PipelineSpec } from '../core/types.js'
import {
  executionLabel,
  resolveMessages,
  roleLabel,
  type MorphismsLocale,
  type MorphismsMessages,
} from './messages.js'
import { useMorphismsPrimitives, type PrimitiveSelectOption } from './primitives.js'
import { SchemaConfigForm } from './schema-form.js'

export interface PipelineEditorProps {
  readonly spec: PipelineSpec
  readonly registry: MorphismRegistry
  readonly onChange: (next: PipelineSpec) => void
  readonly resolveRefOptions?: (refKind: string) => readonly PrimitiveSelectOption[]
  readonly readOnly?: boolean
  readonly locale?: MorphismsLocale
  readonly messages?: Partial<MorphismsMessages>
  readonly className?: string
}

function nextNodeId(nodes: readonly PipelineNodeSpec[], morphismId: string): string {
  const existing = new Set(nodes.map(node => node.id))
  for (let i = 1; ; i++) {
    const candidate = `${morphismId}-${i}`
    if (!existing.has(candidate)) return candidate
  }
}

/**
 * Ordered vertical pipeline track editor (structured list, not a freeform 2D canvas).
 * Preserves unregistered `morphismId` entries as read-only placeholder cards without losing config.
 */
export function PipelineEditor({
  spec,
  registry,
  onChange,
  resolveRefOptions,
  readOnly,
  locale = 'en',
  messages: overrides,
  className,
}: PipelineEditorProps) {
  const { ActionMenu, Badge, Switch } = useMorphismsPrimitives()
  const messages = React.useMemo(() => resolveMessages(locale, overrides), [locale, overrides])
  const [collapsedIds, setCollapsedIds] = React.useState<ReadonlySet<string>>(() => new Set())
  const baseId = React.useId()

  const definitions = registry.list().filter(inspectInstances(spec, registry).canAdd)

  const updateNodes = (nodes: readonly PipelineNodeSpec[]) => {
    onChange({ version: 1, nodes })
  }

  const moveNode = (index: number, delta: -1 | 1) => {
    const target = index + delta
    if (target < 0 || target >= spec.nodes.length) return
    const next = [...spec.nodes]
    const [item] = next.splice(index, 1)
    next.splice(target, 0, item)
    updateNodes(next)
  }

  const clearCollapsed = (id: string) => {
    setCollapsedIds(prev => {
      if (!prev.has(id)) return prev
      const next = new Set(prev)
      next.delete(id)
      return next
    })
  }

  const toggleExpand = (id: string) => {
    setCollapsedIds(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const addNode = (morphismId: string) => {
    // A controlled spec or registry can change while the menu is open.
    const def = definitions.find(item => item.id === morphismId)
    if (!def) return
    const id = nextNodeId(spec.nodes, def.id)
    const node: PipelineNodeSpec = {
      id,
      morphismId: def.id,
      enabled: true,
      config: { ...defaultConfigForSchema(def.schema), ...def.defaultConfig },
    }
    clearCollapsed(id)
    const modelIndex = def.role === 'segment'
      ? spec.nodes.findIndex(item => registry.get(item.morphismId)?.execution === 'model')
      : -1
    const at = modelIndex < 0 ? spec.nodes.length : modelIndex
    updateNodes([...spec.nodes.slice(0, at), node, ...spec.nodes.slice(at)])
  }

  const runAction = (index: number, action: string) => {
    if (action === 'up') moveNode(index, -1)
    else if (action === 'down') moveNode(index, 1)
    else if (action === 'remove') updateNodes(spec.nodes.filter((_, i) => i !== index))
  }

  return (
    <div className={['tm-pipeline', className].filter(Boolean).join(' ')}>
      {spec.nodes.length === 0 ? (
        <div className="tm-pipeline-empty">{messages.emptyPipeline}</div>
      ) : (
        <ol className="tm-pipeline-track" role="list">
          {spec.nodes.map((node, index) => {
            const def = registry.get(node.morphismId)
            const missing = !def
            const hasConfig = Boolean(def && def.schema.fields.length > 0)
            const canConfigure = hasConfig && node.enabled
            const expanded = canConfigure && !collapsedIds.has(node.id)
            const validation = def ? validateConfig(def.schema, node.config) : undefined
            const label = def?.label ?? node.morphismId
            const formId = `${baseId}-${node.id}`

            return (
              <li
                key={node.id}
                className="tm-node-card"
                data-node-id={node.id}
                data-morphism-id={node.morphismId}
                data-enabled={String(node.enabled)}
                data-missing={String(missing)}
              >
                <div className="tm-node-header">
                  <span className="tm-node-order">{index + 1}</span>
                  <div className="tm-node-copy">
                    <div className="tm-node-title">
                      {canConfigure ? (
                        <button
                          type="button"
                          className="tm-node-toggle"
                          aria-expanded={expanded}
                          aria-controls={expanded ? formId : undefined}
                          onClick={() => toggleExpand(node.id)}
                        >
                          <span>{label}</span>
                          <svg className="tm-node-chevron" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                            <path d="M4.5 3 7.5 6l-3 3" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
                          </svg>
                        </button>
                      ) : (
                        <span>{def ? label : `${messages.missingMorphismTitle}: ${label}`}</span>
                      )}
                      {def ? (
                        <>
                          <Badge tone={def.execution === 'model' ? 'warn' : 'accent'}>
                            {executionLabel(def.execution, messages)}
                          </Badge>
                          <Badge tone="neutral">{roleLabel(def.role, messages)}</Badge>
                        </>
                      ) : (
                        <Badge tone="warn">{messages.missingMorphismTitle}</Badge>
                      )}
                    </div>
                    {def?.description && <small className="tm-node-desc">{def.description}</small>}
                  </div>
                  <div className="tm-node-actions">
                    {!readOnly && (
                      <ActionMenu
                        kind="more"
                        label={`${messages.moreActions}: ${label}`}
                        actions={[
                          { id: 'up', label: messages.moveUp, disabled: index === 0 },
                          { id: 'down', label: messages.moveDown, disabled: index === spec.nodes.length - 1 },
                          { id: 'remove', label: messages.remove, danger: true },
                        ]}
                        onSelect={action => runAction(index, action)}
                      />
                    )}
                    <Switch
                      label={`${messages.enabled}: ${label}`}
                      checked={node.enabled}
                      disabled={readOnly}
                      onChange={enabled => {
                        if (enabled) clearCollapsed(node.id)
                        updateNodes(spec.nodes.map((item, i) => i === index ? { ...item, enabled } : item))
                      }}
                    />
                  </div>
                </div>

                {missing && (
                  <div className="tm-node-missing" role="status">
                    <small>{messages.missingMorphismHint}</small>
                    <pre className="tm-node-raw-config">{JSON.stringify(node.config, null, 2)}</pre>
                  </div>
                )}

                {def && expanded && (
                  <div id={formId} className="tm-node-config">
                    <SchemaConfigForm
                      schema={def.schema}
                      value={node.config}
                      issues={validation && !validation.ok ? validation.issues : []}
                      resolveRefOptions={resolveRefOptions}
                      disabled={readOnly}
                      locale={locale}
                      messages={overrides}
                      onChange={config =>
                        updateNodes(spec.nodes.map((item, i) => i === index ? { ...item, config } : item))
                      }
                    />
                  </div>
                )}
              </li>
            )
          })}
        </ol>
      )}

      {!readOnly && definitions.length > 0 && (
        <div className="tm-pipeline-add">
          <ActionMenu
            kind="add"
            label={messages.addMorphism}
            actions={definitions.map(def => ({ id: def.id, label: def.label }))}
            onSelect={addNode}
          />
        </div>
      )}
    </div>
  )
}
