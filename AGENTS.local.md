# AGENTS.local

Project rules for `@miorin/text-morphisms` supplement [AGENTS.md](AGENTS.md).

- [DESIGN.md](DESIGN.md) owns product boundaries, morphism algebra, dynamic schema,
  review semantics and UI invariants in Chinese.
- [README.md](README.md) and [README.zh.md](README.zh.md) cover installation and usage in English and Chinese.
- Keep zero runtime `dependencies` and zero `@deepseek-ai/*` references across `package.json`, `src/`,
  `test/`, and `dist/`.
- Keep `./core` (`src/core/` and `src/index.ts`) strictly free of Node built-ins, DOM types,
  and React imports (enforced by `tsconfig.core.json` with `lib: ["ES2022"]`, `types: []`).
- Keep `./react` (`src/react/`) isomorphic with pluggable UI primitives (`MorphismsPrimitives`)
  and zero Node ambient types.
- Run `npm run check` and `npm pack --dry-run` before reporting complete.
  In the shared workspace, format edited Markdown with `PYTHONPATH=../../tools/reflow/src python3 -m reflow md <path>`.
  Keep `AGENTS.md` identical to the workspace shared template.
