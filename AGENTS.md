# AGENTS.md

Development conventions for this repository.

## Source and artifact boundary

- This is a TypeScript source project. All shipped or runtime code, for both host and browser, is written in TypeScript under `src/` and compiled or bundled into JavaScript under `lib/`.
- JavaScript is a build target, never a source language here. The only JavaScript files in this repository are generated outputs under `lib/`; do not author, edit, or add `.js`, `.mjs`, or `.cjs` files anywhere else, including the repository root, `src/`, `tests/`, and `scripts/`. Never patch generated output to fix behavior, and never treat generated JavaScript as the source for another module.
- Every new runtime module starts as a `.ts` file under `src/` (browser modules under `src/client/`), is wired into the build, and reaches `lib/` only through `npm run build`. `lib/` is entirely generated: any change there must come from a matching TypeScript source change and a rebuild.
- The browser entry is `src/client/index.ts`. The build script `scripts/build-client.ts` emits `lib/client.js` with its source map and the DSH module-loader wrapper; keep the `./client` export pointed at `./lib/client.js`. This is also why a hand-written `client.js` must never exist at the repository root: it is an artifact location, not a source location.
- Tooling is TypeScript too: build scripts live in `scripts/*.ts` and tests in `tests/*.ts`, both run with Node's built-in type stripping. Keep them limited to building and testing; never put plugin runtime implementation outside `src/`.

## Commands

- `npm run typecheck`: type-check host, browser, test, and build-script sources in strict mode.
- `npm run build`: emit host files with `tsc` and bundle the browser entry with esbuild.
- `npm test`: type-check, build, then run the TypeScript test suite against `lib/` with Node's built-in type stripping. Add or update tests with every behavior change.

## Plugin constraints

- The browser entry uses named `inject` and `apply` exports. Keep `@deepseek-ai/dsh-timeline` out of `dsh.client.inject`; the client reaches Timeline through host services and UI slots.
- Keep the host/client RPC contract in sync: channel `/timeline-fix`, method `remove`, payload `{ sessionId, treeIds }`, and result `{ ok: true, value }` or `{ ok: false, error }`. Validate and authorize on the host.
- Removal must stay silent: never start a model turn. Queue the notice with `agent.inject` and flush as the existing implementation does; report `removed`, `keptActive`, `unknown`, `notified`, and `draft` accurately.
- Preserve busy semantics: while the agent runs, delete selected old trees but keep the active tree and report it; while idle, the active tree may be removed. Use Timeline's official storage and edit paths instead of mutating private state.
- Keep UI copy in `src/client/locales/en.ts` and `src/client/locales/zh.ts`. The English dictionary defines the compile-time key contract exported by `src/client/i18n.ts`; Chinese must satisfy it exactly. Register `dictionaries` under `LOCALE_NAMESPACE`, never inline translation tables in components, and keep key/placeholder parity tests passing.
- Keep browser styles in `src/client/styles.css` and import them as text from TypeScript; the client build inlines them. Do not embed CSS blocks in component code.
- Reuse existing DSH theme tokens and components; do not hardcode theme colors.

## Style and review

- Markdown documents and commit messages must not hard-wrap lines; put each paragraph or list item on one line.
- Write commit messages in English using Conventional Commits, such as `feat: ...`, `fix: ...`, or `docs: ...`.
- Do not commit or push without explicit user approval after review. Do not restart a running DSH session to test changes; ask the user to restart when the host or manifest needs reloading.
