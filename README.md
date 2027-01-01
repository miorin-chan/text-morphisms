# @miorin/text-morphisms

English | [中文](README.zh.md)

Functional unary text-rewriting morphism pipeline, chunk-lifting combinator,
declarative dynamic schema, headless step-reversible review state machine, built-in `spaced-acronyms`
and `chinese-numerals` morphisms, and isomorphic React editor and review UI.
Ships ES modules and TypeScript declarations with zero runtime dependencies.

## Entry points

- `@miorin/text-morphisms` / `@miorin/text-morphisms/core` — zero Node, DOM, React, or host dependencies.
- `@miorin/text-morphisms/glossary` — layered rules, longest-match scanning, suggestions, and personal references.
- `@miorin/text-morphisms/react` — isomorphic controlled `<PipelineEditor>`, `<SchemaConfigForm>`,
  `<RewriteReview>`, and `<InlineTermReview>`.

## Core usage

```ts
import { resolveDefaultAcronyms } from '@miorin/cs-ai-acronyms'
import {
  buildReviewState,
  createMorphismRegistry,
  createSpacedAcronymsDefinition,
  renderReviewedText,
  runPipeline,
} from '@miorin/text-morphisms'

const catalogue = resolveDefaultAcronyms({
  extraLayers: [{ source: 'workspace', entries: ['DSH'] }],
})

const registry = createMorphismRegistry([createSpacedAcronymsDefinition()])

const trace = await runPipeline(
  'Use A P I with D S H and I P V 6.',
  {
    version: 1,
    nodes: [
      { id: 'acronyms', morphismId: 'spaced-acronyms', enabled: true, config: {} },
    ],
  },
  registry,
  {
    resolveRef: (kind, id) => kind === 'acronyms' && id === 'active' ? catalogue : undefined,
  },
)

const review = buildReviewState(trace)
console.log(renderReviewedText(review)) // Use API with DSH and IPv6.
```

For overlapping multi-step edits, `setReviewItemStep(review, edit.id, stepIndex)` rolls back to any intermediate step
(for example keeping step 1's deterministic acronym merge while undoing a downstream model rewrite)
without re-running any morphism.

## Limit instances for one registry

Set `maxInstances` when registering a pass.
Omit it for unrestricted reuse. Disabled nodes count toward the limit.
`PipelineEditor` offers only available passes and hides the add controls when the registry is full.

```ts
import { createMorphismRegistry, createSpacedAcronymsDefinition, validateRegisteredPipeline } from '@miorin/text-morphisms'

const registry = createMorphismRegistry([{ ...createSpacedAcronymsDefinition(), maxInstances: 1 }])
const checked = validateRegisteredPipeline({
  version: 1,
  nodes: [{ id: 'first', morphismId: 'spaced-acronyms', enabled: true, config: {} }],
}, registry)
if (checked.ok) console.log(checked.value.nodes[0].config) // { catalogueRef: 'active', preselect: true }
```

Before saving, check the returned issues for unknown passes, excess instances or invalid parameters.
`runPipeline` aborts an over-limit plan before the first call.
Missing passes retain their `onError` behavior.

## Share glossary rules across passes

Compile once per scope. A draft can reuse one scan to show both sets of suggestions before applying either.
The acronym pass defaults to the `active` catalogue.
Supply overrides and disabled spellings in the catalogue.

```ts
import { spacedAcronymsMorphism } from '@miorin/text-morphisms/core'
import { compileTerms, glossarySuggestionsMorphism, mergeTerms } from '@miorin/text-morphisms/glossary'

const index = compileTerms(mergeTerms([], [], [{ from: 'A P I settings', to: 'Preferences' }]))
const text = 'Open A P I settings, then check A P I.'
const scan = index.scan(text)
const view = {
  entries: [{ term: 'API', source: 'public' }],
  protectedRanges: (input: string) => (input === text ? scan : index.scan(input)).ranges,
}
const terms = glossarySuggestionsMorphism(text, {}, { resolveRef: () => scan })
const merged = spacedAcronymsMorphism(text, {}, { resolveRef: () => view })
console.log(terms.patches[0].to, merged.patches[0].to) // Preferences API
```

`scan.ranges` includes muted, cyclic, and already correct phrases.
The acronym pass skips each overlapping edit.
After an upstream step changes the text, resolve the scan against the new input.

For sentence examples, call `exampleReferences(global, workspace, excluded)` from the same entry point.
Read `pinned` for fixed sentences and call `search(text)` on the current input for related sentences.

## Built-in Chinese numeral pass

`createChineseNumeralsDefinition()` converts exact compound integers, serial digit runs (`四零六零 → 4060`),
decimals/versions, percentages/per-milles, and common aspect ratios (`四比三 → 4:3`, `16比九 → 16:9`) locally
while preserving standalone digits, idioms, approximations, colloquial shorthand, and clock times.
`normalizeChineseNumeral(raw)` exposes the same strict value normalizer for downstream change checks.

## Lift a morphism across external spans

Use `chunkMorphism(morphism, selectSpans)` to run a bounded-context unary morphism
across non-overlapping UTF-16 spans supplied by the caller and lift patches back onto full-text coordinates.

```ts
import { chunkMorphism } from '@miorin/text-morphisms'

const perChunk = chunkMorphism(
  text => ({ patches: [{ start: 0, end: 0, to: '> ' }] }),
  text => [{ start: 0, end: text.length }],
)
```

## React usage

```tsx
import { MorphismsPrimitivesProvider, PipelineEditor, RewriteReview } from '@miorin/text-morphisms/react'
```

Wrap with `MorphismsPrimitivesProvider` to inject host UI controls (or omit it
to use the built-in zero-dependency default primitives).

For a single set of terminology suggestions, import `InlineTermReview` and `INLINE_TERM_REVIEW_CSS` from the same entry.
Include the CSS once in your stylesheet. Pass the original `text` and `items` sorted
by `start` with non-overlapping UTF-16 ranges `[start, end)` and the replacement `to`.
Supply `previousLabel` and `nextLabel` in the UI language.
Initialize the selection from each rule’s `preselect` value.
Use `isSelected(item)` and `onToggle(item, selected)` to track choices by occurrence.
The host decides when to apply changes and can render actions for the current term through the `children` function.
Set `autoFocus` when opening from the keyboard.

See [DESIGN.md](DESIGN.md) for the morphism algebra, glossary semantics, and review invariants.
