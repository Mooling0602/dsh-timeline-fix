# AGENTS.md

Development conventions for this repository.

## Source and artifact boundary

- This is a TypeScript source project. All shipped or runtime code, for both host and browser, is written in TypeScript under `src/` and compiled or bundled into JavaScript under `lib/`.
- JavaScript is a build target, never a source language here. The only JavaScript files in this repository are generated outputs under `lib/`; do not author, edit, or add `.js`, `.mjs`, or `.cjs` files anywhere else, including the repository root, `src/`, `tests/`, and `scripts/`. Never patch generated output to fix behavior, and never treat generated JavaScript as the source for another module.
- Every new runtime module starts as a `.ts` file under `src/` (browser modules under `src/client/`), is wired into the build, and reaches `lib/` only through `npm run build`. `lib/` is entirely generated: any change there must come from a matching TypeScript source change and a rebuild.
- The browser entry is `src/client/index.ts`. The build script `scripts/build-client.ts` emits `lib/client.js` with its source map and the DSH module-loader wrapper; keep the `./client` export pointed at `./lib/client.js`. This is also why a hand-written `client.js` must never exist at the repository root: it is an artifact location, not a source location.
- Tooling is TypeScript too: build scripts live in `scripts/*.ts`, CI tools live in `.github/scripts/*.ts`, and tests live in `tests/*.ts`; all run with Node's built-in type stripping. Keep them limited to building, CI verification, and testing; never put plugin runtime implementation outside `src/`.

## Commands

- `npm run typecheck`: type-check host, browser, test, build-script, and CI-script sources in strict mode.
- `npm run build`: emit host files with `tsc` and bundle the browser entry with esbuild.
- `npm test`: type-check, build, then run the TypeScript test suite against `lib/` with Node's built-in type stripping. Add or update tests with every behavior change.

## Compatibility CI

- `.github/workflows/ci.yml` runs on pushes to `main`, pull requests, and manual dispatch. The `test` job runs the repository checks and emits a DSH version matrix; `verify` boots each matching published DSH release and then packs the plugin in `build`.
- Pushes whose head commit subject uses the `docs` or `chore` type (with an optional scope or `!` breaking marker), or `ci(no-build):` or `ci(no-build)!:`, skip the entire job graph. Plain `ci` and `ci(build)` still run; pull requests and manual dispatch always run. Skipped pushes must not cancel earlier runs, so do not add cross-run cancellation. Reserve `chore` for changes that cannot affect plugin behavior, build output, or compatibility; use `fix` by default for maintenance that can.
- Keep `engines.dsh` as the compatibility contract. `.github/scripts/discover-dsh-versions.ts` derives the matrix from it using `semver` with `includePrerelease: true`, matching DSH's admission behavior, and fails instead of truncating above the GitHub Actions limit of 256 jobs.
- The supported lower bound is DSH `0.3.0-rc.1`: keep every `0.3.0` rc release and later `0.3.x` release in `engines.dsh`. Verify the Timeline service, client slot/sidebar APIs, and profile boot before lowering it below rc.1.
- The default `web` profile does not enable official Timeline. Each `verify` job must install the official `@deepseek-ai/dsh-timeline` at the matrix version, link this repository into the same isolated profile, and require the linked Host plugin to reach the active Cordis fiber state alongside the Timeline service.
- Use GitHub Actions whose runtime is Node 24: `actions/checkout@v7`, `actions/setup-node@v7`, `actions/upload-artifact@v7`, and `pnpm/action-setup@v6`. Do not downgrade any of them to a Node 20 release. GitHub-hosted jobs use Node 24.22.3 to match DSH's own engine floor, even though this plugin's `engines.node` remains `>=22.18`.
- Keep the CI script tests in `tests/discover-dsh-versions.test.ts` and `tests/dsh-link-smoke.test.ts` passing with `npm test`.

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
