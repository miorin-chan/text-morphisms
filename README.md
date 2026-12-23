# @miorin/text-morphisms

English | [中文](README.zh.md)

Functional unary text-rewriting morphism pipeline, declarative dynamic schema,
headless step-reversible review state machine, built-in `spaced-acronyms` morphism,
and isomorphic React editor and review UI.
Ships ES modules and TypeScript declarations with zero runtime dependencies.

## Entry points

- `@miorin/text-morphisms` / `@miorin/text-morphisms/core` — zero Node, DOM, React, or host dependencies.
- `@miorin/text-morphisms/react` — isomorphic controlled `<PipelineEditor>`, `<SchemaConfigForm>`,
  and `<RewriteReview>` with pluggable `MorphismsPrimitives`.

## Core usage

```ts
import { resolveDefaultAcronyms } from '@miorin/cs-ai-acronyms'
import {
  buildReviewState,
  createMorphismRegistry,
  createSpacedAcronymsDefinition,
  renderReviewedText,
  runPipeline,
  setReviewItemStep,
} from '@miorin/text-morphisms'

const catalogue = resolveDefaultAcronyms({
  extraLayers: [{ source: 'workspace', entries: ['DSH'] }],
})

const registry = createMorphismRegistry([createSpacedAcronymsDefinition('default')])

const trace = await runPipeline(
  'Use A P I with D S H and I P V 6.',
  {
    version: 1,
    nodes: [
      { id: 'acronyms', morphismId: 'spaced-acronyms', enabled: true, config: { catalogueRef: 'default' } },
    ],
  },
  registry,
  {
    resolveRef: (kind, id) => kind === 'acronyms' && id === 'default' ? catalogue : undefined,
  },
)

const review = buildReviewState(trace)
console.log(renderReviewedText(review)) // Use API with DSH and IPv6.
```

For overlapping multi-step edits, `setReviewItemStep(review, edit.id, stepIndex)` rolls back to any intermediate step
(for example keeping step 1's deterministic acronym merge while undoing a downstream model rewrite)
without re-running any morphism.

## React usage

```tsx
import { MorphismsPrimitivesProvider, PipelineEditor, RewriteReview } from '@miorin/text-morphisms/react'
```

Wrap with `MorphismsPrimitivesProvider` to inject host UI controls (or omit it
to use the built-in zero-dependency default primitives).

See [DESIGN.md](DESIGN.md) for the morphism algebra, invariants, and long-term integration roadmap.
