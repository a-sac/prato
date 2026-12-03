---
id: 021b
slug: insa-build-fetch
milestone: M2
critical: false        # build plumbing + reference data with no person data; consumers that turn values into recommendations (025a, 030) carry their own critical tags
deps: [021a, 002a, 010a]   # 010a: Vercel build order and smoke check
blocked_on: ""
---

# 021b — INSA TCA in production: build-time fetch, server-only bundle, curated refs, "Fontes" screen

## Goal
ADR-015 makes INSA TCA the preferred source for Portuguese foods, but forbids committing its values. 021a built the import tooling, but its INSA config has only been run against synthetic grids, and the catalog has no `refs['insa-tca']`. This item does four things. It fetches and validates the official xlsx during the Vercel build and bundles the values into the server function only. It curates INSA codes for at least 90% of the catalog, committing codes only. It labels each food's provenance. It adds the "Eu → Fontes" attribution screen, which both licences require.

**Split (estimated at ~730 changed lines).** This spec is implemented as two PRs:
- **021b1**, about 470 lines: AC1–AC9. It covers the pipeline, bundling, precedence and curation, and has no UI.
- **021b2**, about 260 lines: AC10–AC12. It covers the Fontes screen and `SourceNote`. It depends on 021b1.

Any screen or MCP digest that shows nutrient values depends on 021b2.

## Acceptance criteria
### 021b1: pipeline and curation
- [ ] AC1 Build decision (pure). `decideInsaBuild(env)` lives in `scripts/foods/insa-build.ts`. The module has no domain imports and no network access, and it mirrors 010a's `decideMigrate`:
  - `VERCEL !== '1'` or `VERCEL_ENV === 'development'` → `{ kind: 'local' }`. It never fetches. INSA is imported only if `.cache/foods/raw/insa-tca.xlsx` exists and matches the pin. Otherwise no INSA table is bundled, which is the case for CI and fresh clones.
  - `VERCEL === '1'` and `VERCEL_ENV` is `production` or `preview` → `{ kind: 'fetch' }`, and INSA is **required**.
  - Anything else → `{ kind: 'fail', code: 'envUnknown' }`.
  - The same module exports `INSA_VERSION`, `INSA_SHA256`, `INSA_ATTRIBUTION` and `INSA_OUT` (`.cache/foods/insa-tca-7.1-2026.json`). `sources.ts` reuses these constants, so each value is defined once.
- [ ] AC2 `foods build` command, in `cli.ts`, the only file allowed to call `fetch(` (021a AC9).
  1. It first deletes `INSA_OUT`, so a stale file can never be bundled.
  2. In `fetch` mode it makes up to 3 attempts, each with a 60 s timeout and backoff of 2 s, then 4 s. Only network errors, HTTP 5xx and 429 are retried. A 4xx or a sha256 mismatch fails immediately.
  3. It runs the existing import against the committed catalog.
  4. It applies a gate: `buildFoods(catalog, [insa, ciqual])` must give `invalid: []`, and `missing` must be at most 5%.
  - On any failure it prints `foods:build fail <code>` and exits 1. The codes are `envUnknown`, `fetchFailed`, `sha256Mismatch`, `importFailed` and `gate`, and the output is followed by 021a's issue codes and paths.
  - On success it prints `foods:build ok insa-tca rows=<n>` or `foods:build skip insa-tca`.
  - Output never contains nutrient values or source names. Files are written only under `.cache/foods/`.
- [ ] AC3 Build order. The app `build` script becomes `typecheck && vite build && node scripts/foods/run.ts build && node scripts/vercel-output.ts && node scripts/smoke-output.ts && node scripts/db-migrate.ts`.
  - If INSA is unreachable or invalid on Vercel, **the build fails before any migration**. Vercel does not promote a failed build, so the previous deployment stays live.
  - There is no Ciqual fallback build (see the ADR below).
- [ ] AC4 Server bundle only.
  - `server/foods/insa-bundled.ts` exports `insaTable: ImportedSourceTable | null = null`.
  - `vercel-output.ts` adds an esbuild `onLoad` plugin that replaces that module with `export const insaTable = <INSA_OUT JSON>;` when the file exists. In `fetch` mode a missing file throws.
  - `smoke-output.ts` adds two checks:
    - (a) No file under `.vercel/output/static/` contains `INSA_SHA256`. The pin is a sentinel: it only reaches a bundle through the table's `file.sha256`.
    - (b) In `fetch` mode, `/api/health` reports `foods['insa-tca'] === INSA_VERSION` and `api.func/index.mjs` contains the pin. In `local` mode without a raw file, it reports `null`.
  - A test fails if any file in `src/**` imports from `server/` or `scripts/`.
- [ ] AC5 Server food data. `server/foods/data.ts` exposes `createFoodData(insa)`.
  - It throws at cold start unless `validateSourceTable(insa).ok`, `source === 'insa-tca'` and `version === INSA_VERSION`. The smoke check therefore fails the build.
  - It builds once, from the committed catalog plus `ciqual-2025.json` (JSON imports bundled by esbuild), and exposes `foods`, `byId(id)` and `versions: { 'insa-tca': string | null, ciqual: string }`.
  - `createApp` takes `foods: FoodData`. `vercel.ts` passes `createFoodData(insaTable)` and `dev.ts` passes `createFoodData(null)`.
  - `/api/health` gains `foods: versions`. It is public and carries versions only.
- [ ] AC6 Precedence and provenance. Given an entry that references both sources and both tables are loaded, `food.source` is `{ source: 'insa-tca', version: INSA_VERSION, code }`.
  - An entry with only a Ciqual ref, or any entry when INSA is absent, uses Ciqual.
  - A food never mixes nutrients from different sources (existing `buildFoods`, ADR-015).
  - The new pure domain function `foodProvenance(food)` returns `{ source, version, code, estimate }`. `estimate` reads `refNotes[food.source.source]` only, never the other source's note.
- [ ] AC7 Real-file verification. The implementer runs `foods find` and `foods import insa-tca --review` locally against the owner-fetched file and confirms each of the following. Any difference is fixed in `sources.ts`, and the synthetic INSA grid test is updated to the real header strings, with invented values.
  - the sha256 pin; the sheet `INSA - BDCA_v 7.1 - 2026` and header row 2; all 13 headers; `Nível 1` = `Bebidas alcoólicas`;
  - the "Informação adicional" sheet, to see which groups are stated per 100 ml. If any group other than alcoholic drinks is, `perMl.value` becomes a list.
- [ ] AC8 Density conflict. `adaptGrid` returns `densityConflict` when two catalog entries share a per-100 ml code but have different `densityGPerMl`. Today the first entry by id wins silently (`entriesByCode`).
- [ ] AC9 Curation (codes only).
  - At least 90% of catalog entries (≥ 198/219) carry `refs['insa-tca']`.
  - Content test: if an entry's Ciqual ref is exact, its INSA ref must not be `approx`. A worse proxy never replaces a better one.
  - INSA proxies get `refNotes['insa-tca']` with generic wording (for example "média de variedades"), and the note never quotes INSA names or values.
  - If 90% cannot be reached honestly, the PR lists the unmatched ids with a reason, and the test threshold becomes the achieved count (floor 80%), logged in `docs/progress.md`. A poor match is never added to reach the number.
  - Commits, PR bodies and issues contain ids, codes and notes only. `--review` output stays in the local terminal.
- [ ] Privacy: global reference data. There is no person, household or plan data. Health adds versions only. Logs carry codes and counts, never values.
- [ ] Token budget: no MCP change. The ADR below sets the rule for future digests.

### 021b2: Fontes screen and provenance label
- [ ] AC10 Screen.
  - Route `/eu/fontes` (`Fontes`), reached from a ≥ 44px row on Eu ("Fontes dos dados").
  - Content is static, from the i18n catalog. It needs no API, so it works offline under the existing offline banner.
  - Order:
    1. Intro: per 100 g of edible part, one source per food, INSA preferred.
    2. INSA section. It shows the attribution **verbatim**, and a test asserts that `ptPT.screens.sources.insa.attribution === INSA_ATTRIBUTION`. It also gives the terms line and a link to the PortFIR page.
    3. Ciqual section: ANSES, updated on 3 de novembro de 2025, Etalab 2.0, the modification statement ("ANSES não subscreve"), and a DOI link. A test derives the date text from `SOURCES.ciqual.version`.
    4. "Estimativas": what an approximate match means.
    5. "Não é aconselhamento médico; o plano da nutricionista prevalece."
  - External links use `target="_blank" rel="noopener noreferrer"` and have an accessible name that ends in "(abre noutro separador)".
- [ ] AC11 `SourceNote({ provenance })` renders `Fonte: INSA v7.1-2026` or `Fonte: Ciqual 2025-11-03`, followed by ` · estimativa` when `estimate` is true. It is a link to `/eu/fontes`. There are unit tests for all four combinations. It is not placed on other screens yet, because none show values.
- [ ] AC12 pt-PT and a11y.
  - Every string is under `screens.sources.*`, `screens.me.sources` and `foods.source.*`, and i18n-lint passes.
  - There is one `h1`, and one `h2` per section.
  - axe is clean at 360px, and the links are reachable and operable by keyboard. Text uses tokens, with no colour-only meaning.

## Design
- **Domain (pure)**: `packages/domain/src/foods/provenance.ts` `foodProvenance`, exported from `foods/index.ts`. `buildFoods` is unchanged.
- **Scripts**:
  - `scripts/foods/insa-build.ts`: decision and constants, domain-free so that `vercel-output.ts` and `smoke-output.ts` can import it under plain `node`.
  - `cli.ts`: a `build` command whose dependencies (`fetchImpl`, `config`, `sleep`) can be injected for tests.
  - `adapt.ts`: `densityConflict`.
  - `sources.ts`: uses the constants.
  - `vercel-output.ts`: the plugin.
  - `smoke-output.ts`: `scanStatic(dir, pin)` and the health `foods` check.
- **Server**: `server/foods/{insa-bundled,data}.ts`, `app.ts` (`foods` option and health field), `vercel.ts` and `dev.ts`.
- **API / MCP / DB**: the health field only. No tool and no migration.
- **UI (021b2)**: `src/screens/Fontes.tsx`, the `/eu/fontes` route in `router.tsx`, a link row in `Eu.tsx`, `src/components/SourceNote.tsx` and `pt-PT.ts` keys.
- **Content and docs**:
  - `catalog.json` gets `refs`/`refNotes` (data edits, one line per entry, not counted towards size).
  - `NOTICE.md`: the INSA row now says that values are fetched at build time and stay server-side only, and that the screen is Eu → Fontes.
  - `RUNBOOK.md`: "INSA in the build", covering the failure codes, what to do on a `sha256Mismatch` (new upstream file → PR with the new pin, version, re-verified headers and re-curated refs) and on an outage (redeploy later).
  - Also update `docs/screens.md` (Eu → Fontes), `docs/progress.md` and the backlog.

## Owner steps
1. Before curation, the owner runs `pnpm --filter @prato/app foods fetch insa-tca` in the 021b1 worktree. The source key is `insa-tca`. INSA's terms are accepted by downloading, so the owner does this, not an agent. The file lands only in the gitignored `.cache/foods/raw/`. The agent then curates with `foods find insa-tca <text>` and checks with `foods import insa-tca --review`.
2. After 021b1 merges, the owner checks that the develop preview build log shows `foods:build ok insa-tca rows=<n>` and `smoke ok`.
3. No Vercel settings change: `VERCEL`/`VERCEL_ENV` are already exposed (010a). The ADR-015 email to INSA stays optional.

## Test plan
- **Property tests (fast-check)**:
  - `decideInsaBuild` never returns `fetch` unless `VERCEL === '1'` and `VERCEL_ENV` is `production` or `preview`.
  - `foodProvenance().estimate` depends only on the note for the chosen source.
  - Permuting the catalog never changes which source is chosen.
- **Unit tests**:
  - The env decision table.
  - `build` with a fake fetch and a synthetic xlsx plus config (021a's stored-zip helper): 503 then 200 → ok; sha256 mismatch, not retried, nothing written; 404 with no retry; an import failure removes `INSA_OUT`; local mode without a raw file → skip; the gate fails on > 5% missing.
  - `densityConflict`.
  - The plugin replaces the module: build a tiny entry with esbuild into a tmp dir.
  - `scanStatic` on tmp dirs.
  - `createFoodData` with a synthetic INSA table (invented values, real catalog codes) covering precedence, absent INSA, a wrong version (throws) and an invalid table (throws).
- **Contract tests**: the `/api/health` shape includes `foods` in both modes. The route-coverage test stays green.
- **Content tests**: INSA ref coverage (AC9), the approx-vs-exact rule, and `content/foods/` still holding no INSA file.
- **E2E (021b2)**: Eu → "Fontes dos dados" → Fontes, using the keyboard only. axe at 360px. Both external links have `rel` and their accessible names.

## Out of scope
Showing values on other screens or in MCP; USDA gaps; storing foods in the DB; runtime refresh; a build cache for the raw file (a follow-up if outages bite); changing ADR-015 if INSA grants permission.

## Risks / notes
- **Fail-closed availability.** An INSA outage or republish blocks deploys, but never breaks the live app. Retries absorb blips. If it recurs, add a sha-gated copy of the raw file in the Vercel build cache as a follow-up.
- **Wrong mappings.** The ±10% tolerance does not hide a wrong food. The reviewer checks `--review` locally, and every preview build re-validates the codes against the real file.
- **CI never sees INSA**, so a bad INSA code shows up only in the preview build (`importFailed unknownCode <code>`). That build is the gate before `main`.
- **Leaks through review.** Pasting `--review` output into a PR would publish INSA values. This is a reviewer check (AC9).

### Proposed ADR: "INSA build-time bundling: fail closed, per-food precedence, provenance labels"
- **Decision**:
  - Vercel builds (production and preview) fetch the pinned INSA xlsx with retries, validate it, and bundle the referenced subset into the server function only. A sentinel check guards static output.
  - If the fetch or validation fails, the build fails before migrations, and the previous deployment keeps serving.
  - There is no automatic Ciqual fallback. A fallback would silently switch the source, and the numbers, for about 90% of foods between deployments. Plan-fit results and derived targets would shift without any user action (safety rules 2 and 5), and labels alone would not stop that.
  - Local builds and CI use INSA only from a locally fetched, pinned raw file, so they stay offline.
  - Precedence stays per food: INSA > Ciqual > USDA, one source per food. An INSA ref is added only when it matches at least as well as the Ciqual ref.
  - Wherever values appear, they carry `foodProvenance` and a `SourceNote` linking to Eu → Fontes. Future MCP digests that include values add one short `src` attribution per response.
- **Alternatives**:
  - Fall back to Ciqual with a "fonte: Ciqual" label. Rejected: the numbers move silently.
  - Fail closed only on production. Rejected: a preview must mirror production and is the only real-file check.
  - Read the JSON at runtime from the function directory. Rejected: this needs runtime file-system paths, where an import is bundled and checked by the smoke test.
  - Serve the attribution from an API. Rejected: static i18n works offline, and tests tie it to the pins.
