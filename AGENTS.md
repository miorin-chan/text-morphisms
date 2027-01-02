# Agent Guidelines

Package-specific rules for `@miorin/text-morphisms`, supplementing the enclosing workspace `AGENTS.md`,
`AGENTS.local.md`, and `packages/AGENTS.md`.

- [DESIGN.md](DESIGN.md) owns product boundaries, morphism algebra, dynamic schema,
  review semantics and UI invariants in Chinese.
- [README.md](README.md) and [README.zh.md](README.zh.md) cover installation and usage in English and Chinese.
- Keep zero runtime `dependencies` and zero `@deepseek-ai/*` references across `package.json`, `src/`,
  `test/`, and `dist/`.
- Keep `./core` (`src/core/` and `src/index.ts`) strictly free of Node built-ins, DOM types,
  and React imports (enforced by `tsconfig.core.json` with `lib: ["ES2022"]`, `types: []`).
- Keep `./react` (`src/react/`) isomorphic with pluggable UI primitives (`MorphismsPrimitives`)
  and zero Node ambient types.
- Run `pnpm run check` and `pnpm pack --dry-run` before reporting complete.
