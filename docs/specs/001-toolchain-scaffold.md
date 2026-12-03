---
id: 001
slug: toolchain-scaffold
milestone: M0
critical: false        # tooling only: no auth, no DB, no person data, no nutrition math
deps: [000]
blocked_on: ""
---

# 001 — Toolchain + workspace scaffold

## Goal
Give every later item a working, strict, CI-equivalent gate. After this item, `pnpm install && pnpm check` is green on a fresh clone. The two workspace packages (`packages/domain` and `apps/app`) lint, typecheck, test and build. Domain purity (CLAUDE.md rule 1) and the "no `any` / `@ts-ignore` / skipped tests" rule are enforced by tooling, not by reviewers. The existing CI job (`.github/workflows/ci.yml`, job name `lint · typecheck · test · build`) starts running for real, because it only activates once `pnpm-lock.yaml` exists.

## Acceptance criteria
- [ ] AC1 — Given a fresh clone on Node 24, When `pnpm install --frozen-lockfile && pnpm check` runs, Then it exits 0. `check` runs, in order: `lint` → `typecheck` → `test:coverage` → `build`.
- [ ] AC2 — Given the CI workflow, When a PR targets `develop`, Then the job `lint · typecheck · test · build` (name unchanged, byte for byte) runs install, `pnpm lint`, `pnpm typecheck`, `pnpm test:coverage` and `pnpm build`. It no longer skips when there is no lockfile (a missing lockfile fails).
- [ ] AC3 — Given `packages/domain/src` code that uses `Math.random()`, `Date.now()`, a zero-argument `new Date()`, `fetch`, `process`, `crypto`, or imports `node:*`/`fs`/`path`/`drizzle-orm`/`hono`/`react`/`better-auth`/`@prato/app`, When `pnpm lint` runs, Then it fails with a rule error that names the injected-clock/seed/purity rule.
- [ ] AC4 — Given the domain tsconfig (`lib: ["ES2023"]`, `types: []`), When domain code references `fetch`, `window`, `process` or `Buffer`, Then `pnpm typecheck` fails.
- [ ] AC5 — Given any TS file, When it contains an explicit `any`, `@ts-ignore`/`@ts-nocheck`, `it.skip`/`describe.skip`/`it.only`, or an `eslint-disable` for `no-explicit-any`/`ban-ts-comment` (or any `eslint-disable` without a `-- reason`), Then `pnpm lint` fails. `@ts-expect-error` is allowed only with a description.
- [ ] AC6 — Given domain coverage below 90% for lines, branches, functions or statements on `packages/domain/src/**` (tests excluded), When `pnpm test:coverage` runs, Then it fails.
- [ ] AC7 — Given a misformatted `.ts`/`.json`/`.yml` file, When `pnpm lint` runs, Then `prettier --check` fails. Markdown is not checked by Prettier (this avoids churning the docs tables).
- [ ] AC8 — Given `pnpm install`, Then lefthook installs a `pre-commit` hook that (a) runs `gitleaks git --staged` (or the pinned version's equivalent) when gitleaks is on PATH, and otherwise prints a visible warning and continues; (b) fails if a staged path matches `data/` (except `data/README.md`), `*.pdf` or `.env*` (except `.env.example`); (c) runs Prettier + ESLint on staged files.
- [ ] AC9 — Given the Claude hooks, When `pnpm --filter @prato/domain run typecheck|test` and `pnpm --filter @prato/app run typecheck|test` run (`.claude/hooks/stop_checks.py`), and `pnpm exec prettier|eslint <file>` runs from the root (`format_file.py`), Then they all work.
- [ ] AC10 — Given the checkout contains `.claude/worktrees/**`, `data/**`, `coverage/`, `dist/`, When `pnpm lint` runs, Then those paths are ignored (no duplicate or private files linted).
- [ ] AC11 — Given `apps/app` imports from `@prato/domain` (workspace package, source export), When the app typecheck and tests run, Then the import resolves with no build step for domain.
- [ ] AC12 (post-merge) — After the PR merges into `develop`, the loop opens one GitHub issue labelled `needs-you`, using `.github/ISSUE_TEMPLATE/needs-you.md`. It asks the owner to add `lint · typecheck · test · build` as a required status check on `develop` and `main`, with these options: A) only that check; B) that check plus `secret scan` and `docs sanity` (**recommended**); C) defer. It also asks the owner to confirm that "Allow auto-merge" is on, and suggests `brew install gitleaks`. Agents never change repo settings.
- [ ] Privacy: N/A. No person data, no queries. Verified by the diff: there are no files under `data/` and no `.env*`.
- [ ] pt-PT copy / a11y: N/A. No user-facing strings or UI. The i18n catalog arrives in 002.
- [ ] Token budget (if MCP): N/A. No MCP changes.

## Design
- **Domain (pure)**: one seed module so that coverage and fast-check are wired up for real. It also provides the seeded RNG that CLAUDE.md rule 1 requires (the planner in 030 reuses it).
  - `packages/domain/src/random.ts`: `type RngState` (a branded uint32), `seedRng(seed: number): RngState` (throws `RangeError` on a non-finite seed), `nextFloat(s: RngState): readonly [value: number, next: RngState]` (mulberry32, value in [0, 1)). There is no mutable state.
  - `packages/domain/src/index.ts`: re-exports.
- **API / MCP**: none.
- **DB**: none.
- **UI**: none. `apps/app/src/index.ts` is a placeholder that re-exports from `@prato/domain` to prove the workspace link. 002 replaces it with Vite.
- **Files to touch** (about 550 lines, lockfile excluded):
  - Root:
    - `package.json`: `private`, `type: module`, `packageManager: pnpm@<exact local version>`, `engines.node >=24`.
    - Scripts: `lint` = `eslint . --max-warnings 0 && prettier --check .`, `format`, `typecheck` = `pnpm -r typecheck`, `test` = `pnpm -r test`, `test:coverage` = `pnpm -r test:coverage`, `build` = `pnpm -r --if-present build`, `check`, `prepare` = `lefthook install`.
    - Other root files: `pnpm-workspace.yaml` (`apps/*`, `packages/*`, a build-script allowlist if the pinned pnpm needs one), `.nvmrc` (24), `tsconfig.base.json`, `eslint.config.js`, `eslint/domain-purity.js`, `.prettierrc.json`, `.prettierignore`, `lefthook.yml`.
  - `packages/domain/`:
    - `package.json`: name `@prato/domain`, `exports: {".": "./src/index.ts"}`, scripts `typecheck`, `test`, `test:coverage`. There is no build script; the package is source-only and consumers bundle it.
    - Also `tsconfig.json`, `vitest.config.ts` (coverage v8, thresholds 90 ×4), `src/random.ts`, `src/random.test.ts`, `test/purity-lint.test.ts`.
  - `apps/app/`:
    - `package.json`: name `@prato/app`, dependency `@prato/domain: workspace:*`, scripts `typecheck`, `test`, `test:coverage`, and `build` = `tsc -p tsconfig.json --noEmit` (a placeholder until 002).
    - Also `tsconfig.json` (adds the DOM lib), `vitest.config.ts`, `src/index.ts`, `src/workspace.test.ts`.
  - Edits:
    - `.github/workflows/ci.yml`: remove the `detect` gating in the `check` job and change `pnpm test -- --coverage` to `pnpm test:coverage`. pnpm forwards a literal `--`, so Vitest would silently ignore `--coverage`.
    - `docs/decisions.md`: ADR-010.
    - `docs/backlog.md`: set 001 to `in-review`.
    - `docs/progress.md`: add a row.
- **TS strict** (`tsconfig.base.json`): `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitOverride`, `noFallthroughCasesInSwitch`, `verbatimModuleSyntax`, `isolatedModules`, `module: ESNext`, `moduleResolution: Bundler`, `target`/`lib` ES2023, `skipLibCheck`, `noEmit`.
- **ESLint** (flat config, ESLint 9+):
  - `typescript-eslint` `strictTypeChecked` + `stylisticTypeChecked` with `projectService` (`allowDefaultProject` for root `*.js`/`*.config.ts`).
  - Rules: `no-explicit-any: error`, `ban-ts-comment` (ts-expect-error allowed with a description).
  - `@vitest/eslint-plugin`: `no-disabled-tests` and `no-focused-tests` are errors.
  - `@eslint-community/eslint-plugin-eslint-comments`: `require-description`, plus `no-restricted-disable` for the `any`/ts-comment rules.
  - `eslint-config-prettier` comes last.
  - The domain purity block lives in `eslint/domain-purity.js`, is scoped to `packages/domain/src/**`, and uses only untyped rules (`no-restricted-syntax`/`-properties`/`-globals`/`-imports`). It is imported by both the config and the purity test.
- **Decisions (land as ADR-010 in this PR)**:
  - Toolchain: ESLint flat + typescript-eslint strict-type-checked, Prettier (not Markdown), Vitest with v8 coverage, fast-check, lefthook (with gitleaks locally best-effort; the CI `secret scan` job is the hard gate).
  - `@prato/domain` is a source-only internal package with no build step.
  - `pnpm check` mirrors the CI job step for step, including `build`.
  - Domain purity is enforced by lint rules plus a lib/types-restricted tsconfig.
  - Versions: the latest stable releases at implementation time. TypeScript is the newest version that typescript-eslint supports.

## Test plan
- **Property tests** (`random.test.ts`, fast-check):
  - Determinism: the same seed gives the same first N values.
  - Range: every value is in [0, 1) for any integer seed and any step count.
  - Purity: `nextFloat` does not mutate its input and returns a new state.
  - Validity: `seedRng` maps any finite number to a valid uint32 state, and non-finite seeds throw `RangeError`.
  - Example test: with a fixed seed, the mean of 10k draws is within 0.5 ± 0.02.
  - Together these keep domain coverage at 100%.
- **Contract tests (tooling)**: `test/purity-lint.test.ts` uses the ESLint Node API with `overrideConfigFile: true` and the exported purity block plus the TS parser, then calls `lintText` with a virtual path under `packages/domain/src/`.
  - Each AC3 violation produces ≥ 1 error.
  - A clean snippet that uses `seedRng` and an injected `now: () => Date` parameter produces 0 errors.
- **Workspace test**: `apps/app/src/workspace.test.ts` imports `seedRng`/`nextFloat` from `@prato/domain` and asserts determinism (AC11).
- **Manual/CI verification** in the PR description:
  - Paste the output of `pnpm check`.
  - Show that a temporary local edit adding `Math.random()` in domain fails `pnpm lint`, and one adding an `any` fails too (do not commit these).
  - Confirm that the CI job `lint · typecheck · test · build` ran (not skipped) and printed a coverage table.
- **E2E**: none. Playwright and axe come in 003.

## Out of scope
- Vite, React, Tailwind, the PWA, Hono and i18n: all in 002.
- Playwright/axe, token-budget test scaffold, CodeQL changes: 003. `codeql.yml` is untouched; it starts analysing automatically once the lockfile exists.
- Branch protection and repo settings. These are owner-only (AC12).
- A gitleaks config or allowlist file (the default rules are enough for now). Installing gitleaks on the owner's machine.

## Risks / notes
- **Auto-merge without a required check**: until the owner adds the required check (AC12), `gh pr merge --auto` may merge before CI finishes. For this PR and every PR until the issue is resolved, the loop must wait for `gh pr checks --watch` to pass before merging.
- **Workflow file push**: pushing changes to `.github/workflows/` needs a token with `workflow` scope. If the push is rejected, revert the `ci.yml` edit and instead set Vitest `coverage.enabled: process.env.CI === 'true'` in both package configs, so the existing `pnpm test -- --coverage` step still enforces thresholds. Note this in the PR, and mention it in the AC12 issue.
- **pnpm build-script policy**: recent pnpm versions block dependency build scripts. Allowlist only what is needed (e.g. `esbuild`). Lefthook is installed through the root `prepare` script, not a dependency postinstall. `pnpm install --frozen-lockfile` must be warning-free in CI.
- **Typed lint cost**: `projectService` over two small packages is fine. Keep the purity test untyped so it runs fast and does not depend on tsconfig membership.
- **Dependabot**: the npm ecosystem starts opening PRs once `package.json` exists. This is expected.
- The CI job name uses U+00B7 middle dots. Do not retype it; leave that line untouched.
