import type { MorphismDefinition } from './types.js'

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
    byId.set(def.id, def)
  }
  const ordered = [...byId.values()]
  return {
    get: id => byId.get(id),
    has: id => byId.has(id),
    list: () => ordered,
  }
}
