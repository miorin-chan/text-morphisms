import { validateConfig, validatePipelineSpec, type ValidationResult } from './schema.js'
import type { MorphismDefinition, PipelineNodeSpec, PipelineSpec, ValidationIssue } from './types.js'

export interface MorphismRegistry {
  get(id: string): MorphismDefinition<any> | undefined
  has(id: string): boolean
  list(): readonly MorphismDefinition<any>[]
}

export function createMorphismRegistry(
  definitions: readonly MorphismDefinition<any>[],
): MorphismRegistry {
  const byId = new Map<string, MorphismDefinition<any>>()
  for (const def of definitions) {
    if (byId.has(def.id)) {
      throw new Error(`Duplicate morphism id "${def.id}"`)
    }
    if (def.maxInstances !== undefined && (!Number.isSafeInteger(def.maxInstances) || def.maxInstances < 1)) {
      throw new RangeError(`maxInstances for "${def.id}" must be a positive integer`)
    }
    byId.set(def.id, def)
  }
  const ordered = [...byId.values()]
  return {
    get: id => byId.get(id),
    has: id => byId.has(id),
    list: () => ordered,
  }
}

/** The editor, save boundary and execution preflight count the same nodes. */
export function inspectInstances(spec: PipelineSpec, registry: MorphismRegistry) {
  const counts = new Map<string, number>()
  let excess: { node: PipelineNodeSpec; issue: ValidationIssue } | undefined
  for (const [i, node] of spec.nodes.entries()) {
    const id = node.morphismId
    const max = registry.get(id)?.maxInstances
    if (max === undefined) continue
    const count = (counts.get(id) ?? 0) + 1
    counts.set(id, count)
    if (count > max && !excess) {
      excess = { node, issue: { path: `nodes[${i}].morphismId`, code: 'max-instances', params: { id, max } } }
    }
  }
  return {
    excess,
    canAdd: (def: MorphismDefinition<any>) => def.maxInstances === undefined || (counts.get(def.id) ?? 0) < def.maxInstances,
  }
}

/** Check an editable plan against this host's definitions and materialize schema defaults. */
export function validateRegisteredPipeline(value: unknown, registry: MorphismRegistry): ValidationResult<PipelineSpec> {
  const spec = validatePipelineSpec(value)
  if (!spec.ok) return spec
  const { excess } = inspectInstances(spec.value, registry)
  const issues: ValidationIssue[] = excess ? [excess.issue] : []
  const nodes: PipelineNodeSpec[] = []
  for (const [i, node] of spec.value.nodes.entries()) {
    const def = registry.get(node.morphismId)
    const prefix = `nodes[${i}]`
    if (!def) {
      issues.push({ path: `${prefix}.morphismId`, code: 'missing-morphism', params: { id: node.morphismId } })
      continue
    }
    const config = validateConfig(def.schema, node.config)
    if (config.ok) {
      nodes.push({ ...node, config: config.value })
    } else {
      for (const issue of config.issues) issues.push({ ...issue, path: `${prefix}.config.${issue.path}` })
    }
  }
  return issues.length ? { ok: false, issues } : { ok: true, value: { version: 1, nodes } }
}
