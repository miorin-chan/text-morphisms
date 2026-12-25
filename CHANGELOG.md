# Changelog

All notable changes to `@miorin/text-morphisms` are documented in this file.

## Unreleased

- Keep morphisms strictly unary (`Text -> Patch[]`): remove the unreleased `role: 'segment'` branch,
  `sentence-chunks` built-in node, `SegmentSpan.trimEndLength`, and implicit `activeSpans` state from `runPipeline`,
  leaving `chunkMorphism(morphism, selectSpans)` and `validateSpans` as pure helpers.
- Move reorder and remove in `PipelineEditor` into a per-step menu, and add a step with a single choice.
  Hosts can supply both menus through the new `ActionMenu` primitive.
- Commit number and text options when editing ends instead of on every keystroke, through `onCommit` on `Input`.
  Add `parseNumberInput` to bring typed numbers inside the field bounds.
- Select pinned examples and retrieve related sentences locally from workspace and global lists in `./glossary`.
- Share `maxInstances` across `PipelineEditor`, `validateRegisteredPipeline`, and `runPipeline`.
  An over-limit plan aborts before executing any step.
- Add `./glossary` for layered term matching, protected spans, personal references, and `glossary-suggestions`.
- Resolve `spaced-acronyms` against the `active` catalogue by default and respect glossary spans on each input.
  Move `extraAcronyms` and `disabledAcronyms` out of node configuration.
  Supply them through the catalogue instead.

## 0.1.0 - 2026-12-23

- Initial release with unary linear functional morphism pipeline (`runPipeline`, `validatePatches`,
  `applyPatches`), word-level `diffToPatches`, declarative dynamic `ConfigSchema` & `MorphismRegistry`,
  headless step-reversible review state machine (`buildReviewState`), built-in `spaced-acronyms` morphism,
  and isomorphic React `<PipelineEditor>`, `<SchemaConfigForm>`, and `<RewriteReview>`.
