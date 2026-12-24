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
  const { Badge, Button, Select, Switch } = useMorphismsPrimitives()
  const messages = React.useMemo(() => resolveMessages(locale, overrides), [locale, overrides])
  const [collapsedIds, setCollapsedIds] = React.useState<ReadonlySet<string>>(() => new Set())
  const [selectedToAdd, setSelectedToAdd] = React.useState('')

  const definitions = registry.list().filter(inspectInstances(spec, registry).canAdd)
  const selected = definitions.find(def => def.id === selectedToAdd)
  // A controlled spec or registry can change while the user is choosing a step.
  if (selectedToAdd && !selected) setSelectedToAdd('')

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

  const addNode = () => {
    if (!selected) return
    const id = nextNodeId(spec.nodes, selected.id)
    const node: PipelineNodeSpec = {
      id,
      morphismId: selected.id,
      enabled: true,
      config: { ...defaultConfigForSchema(selected.schema), ...selected.defaultConfig },
    }
    clearCollapsed(id)
    if (selected.role === 'segment') {
      const modelIdx = spec.nodes.findIndex(item => registry.get(item.morphismId)?.execution === 'model')
      if (modelIdx >= 0) {
        const next = [...spec.nodes]
        next.splice(modelIdx, 0, node)
        updateNodes(next)
        setSelectedToAdd('')
        return
      }
    }
    updateNodes([...spec.nodes, node])
    setSelectedToAdd('')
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
                  <div className="tm-node-title">
                    <span className="tm-node-order">{index + 1}</span>
                    <span>{def ? def.label : `${messages.missingMorphismTitle}: ${node.morphismId}`}</span>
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
                  <div className="tm-node-actions">
                    <Switch
                      label={`${messages.enabled}: ${def?.label ?? node.morphismId}`}
                      checked={node.enabled}
                      disabled={readOnly}
                      onChange={enabled => {
                        if (enabled) clearCollapsed(node.id)
                        updateNodes(spec.nodes.map((item, i) => i === index ? { ...item, enabled } : item))
                      }}
                    />
                    {!readOnly && (
                      <>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={index === 0}
                          aria-label={messages.moveUp}
                          onClick={() => moveNode(index, -1)}
                        >
                          ↑
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={index === spec.nodes.length - 1}
                          aria-label={messages.moveDown}
                          onClick={() => moveNode(index, 1)}
                        >
                          ↓
                        </Button>
                      </>
                    )}
                    {canConfigure && (
                      <Button size="sm" variant="secondary" onClick={() => toggleExpand(node.id)}>
                        {expanded ? messages.hideConfig : messages.configure}
                      </Button>
                    )}
                    {!readOnly && (
                      <Button
                        size="sm"
                        variant="danger"
                        aria-label={`${messages.remove}: ${def?.label ?? node.morphismId}`}
                        onClick={() => updateNodes(spec.nodes.filter((_, i) => i !== index))}
                      >
                        {messages.remove}
                      </Button>
                    )}
                  </div>
                </div>

                {def?.description && <small className="tm-node-desc">{def.description}</small>}

                {missing && (
                  <div className="tm-node-missing" role="status">
                    <small>{messages.missingMorphismHint}</small>
                    <pre className="tm-node-raw-config">{JSON.stringify(node.config, null, 2)}</pre>
                  </div>
                )}

                {def && expanded && (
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
                )}
              </li>
            )
          })}
        </ol>
      )}

      {!readOnly && definitions.length > 0 && (
        <div className="tm-pipeline-add">
          <Select
            aria-label={messages.addMorphism}
            value={selected?.id ?? ''}
            placeholder={messages.selectMorphismPlaceholder}
            options={definitions.map(def => ({ value: def.id, label: def.label }))}
            onChange={setSelectedToAdd}
          />
          <Button size="sm" variant="primary" disabled={!selected} onClick={addNode}>
            {messages.addMorphism}
          </Button>
        </div>
      )}
    </div>
  )
}
