---
id: 021a
slug: food-import
milestone: M2
critical: false        # offline tooling + reference data; the nutrition math that drives recommendations is 025a (critical)
deps: [021, 020a]      # 020a provides `isPlainText` (src/text.ts)
blocked_on: ""
---

# 021a — Food import scripts: xlsx reader, Ciqual + INSA adapters, committed Ciqual subset

## Goal
021 ships the food model and a catalog of ~219 generic pt-PT foods with empty `refs` and no nutrient values. 025a (derived targets), 026 (recipes) and 030 (planner) need real per-100 g values with provenance. This item adds offline import scripts that turn the official Ciqual 2025 and INSA TCA spreadsheets into validated `SourceTable` JSON. Following ADR-015, only the Ciqual subset for the catalog is committed (Etalab 2.0, attributed). INSA output goes only to the gitignored `/.cache/` until 021b handles it in production. The catalog gains verified `refs.ciqual` and `refs['insa-tca']` codes. The domain only validates; the scripts live in `apps/app/scripts/foods/`.

## Acceptance criteria
- [ ] AC1 Cell mapping. `parseCell(cell)` handles each input as follows. Matching is trimmed and case-insensitive; anything not listed is an error, never a guess.

  | Input | Result |
  |---|---|
  | finite number ≥ 0 | that number |
  | string `^\d+([.,]\d+)?$` | the number (`"4,41"` → 4.41) |
  | `""`, `-`, `–`, `—`, `nd`, `n.d.`, `na`, null | `null` (unknown; never 0) |
  | `traces`, `trace`, `tr`, `vestígios` | `0` + censored `'trace'` |
  | `< x` or `<x` (x in the number form above) | `0` + censored `{ lt: x }` |
  | anything else (negative, Date, boolean, text) | `{ error: 'badCell' }` |
- [ ] AC2 Columns. Headers are matched after `normaliseHeader`: runs of whitespace and `/` become one space, then the result is trimmed. One missing header gives `missingColumn`, a header that appears twice gives `duplicateColumn`, and an absent sheet gives `missingSheet`. Each stops the import. The pinned mapping is:

  | NutrientKey | Ciqual 2025 header | INSA TCA 7.1 header |
  |---|---|---|
  | energyKcal | `Energie, N x facteur Jones, avec fibres (kcal 100 g)` | `Energia [kcal]` |
  | proteinG | `Protéines, N x facteur de Jones (g 100 g)` | `Proteínas [g]` |
  | carbsG | `Glucides (g 100 g)` (CHOAVL) | `Hidratos de carbono [g]` (CHOAVL) |
  | fatG | `Lipides (g 100 g)` | `Lípidos [g]` |
  | fibreG | `Fibres alimentaires (g 100 g)` | `Fibra [g]` |
  | sugarsG | `Sucres (g 100 g)` | `Açúcares [g]` |
  | saturatedFatG | `AG saturés (g 100 g)` | `Ácidos gordos saturados [g]` |
  | saltG | `Sel chlorure de sodium (g 100 g)` | `Sal [g]` |
  | sodiumMg | `Sodium (mg 100 g)` | `Sódio [mg]` |
  | waterG | `Eau (g 100 g)` | `Água [g]` |
  | alcoholG | `Alcool (éthanol) (g 100 g)` | `Álcool [g]` |
  | code / name | `alim_code` / `alim_nom_fr` | `Cod` / `Nome do alimento` |

  Ciqual uses sheet `composition nutritionnelle` with headers in row 1. INSA uses sheet `INSA - BDCA_v 7.1 - 2026` with headers in row 2.
- [ ] AC3 Subset and fail-closed. Given the catalog, `adaptGrid(grid, config, catalog)` emits exactly one row for each distinct `refs[source]` code and nothing else. Each of these makes the result `ok: false` and no file is written:
  - a referenced code that is absent (`unknownCode`);
  - a duplicated code in the source (`duplicateCode`);
  - a `badCell` at `<code>.<key>`;
  - a name that fails the plain-text check (`badName`);
  - any `validateNutrients` error.

  Warnings (`energyMismatch`, `saltSodiumMismatch`) are counted and printed, and never block.
- [ ] AC4 Per 100 ml. Given an INSA row whose `Nível 1` is `Bebidas alcoólicas` (stated per 100 ml), When it is referenced by a catalog entry with `basis: 'ml'` and `densityGPerMl`, Then the values are converted with 021's `per100g({ ml: 100, densityGPerMl })`, rounded to 3 decimals, and the row records `fromMlDensity`. A referenced entry without a density gives `needsDensity`. Ciqual rows are always per 100 g.
- [ ] AC5 Determinism. Rows are sorted by `code` in code-unit order, and nutrient keys follow `NUTRIENT_KEYS` order. Each row takes one line, and the file has a trailing newline. There is no timestamp, so provenance is the version plus the sha256 of the raw file. Given the same raw file and catalog, two runs give byte-identical output. Shuffling the grid rows or the catalog order does not change the output.
- [ ] AC6 Provenance per value. Every value can be traced to `(source, version, file.sha256, row.code, columns[key], censored[key]?)`. The committed table carries `columns` (the source header for each NutrientKey) and `file { name, sha256 }`. A `censored` key is only allowed where the value is exactly 0.
- [ ] AC7 Domain validation. `validateSourceTable(t)` returns errors in a deterministic order:

  | Problem | Code |
  |---|---|
  | blank `version`, `licence` or `attribution` | `blank` |
  | code not matching `^[A-Za-z0-9._-]{1,20}$` | `badRef` |
  | duplicate code, or codes not ascending | `duplicateCode` / `unsorted` |
  | name not plain text (`isPlainText`) | `badText` |
  | name longer than 200 chars | `tooLong` |
  | censored key not 0, or `lt` not in (0, its bound] | `badCensored` |
  | any `validateNutrients` error | (its own code) at `rows[i].nutrients.*` |

  `validateCatalog` (021) also gains `badText` on `name`/`aliases` (020a's plain-text rule, single-line) and `badRef` on `refs` values. An unknown source key in `refs` gives `unknownKey`.
- [ ] AC8 Committed content.
  - `content/foods/sources/ciqual-2025.json` validates with no errors, and its codes are exactly the set of catalog `refs.ciqual`.
  - `buildFoods(catalog, [ciqual])` returns `invalid: []`, and `missing` is at most 5% of entries.
  - ~~At least 90% of catalog entries carry `refs['insa-tca']`.~~ Moved to 021b.
  - `content/foods/` holds no INSA file: only `catalog.json`, `NOTICE.md` and `sources/ciqual-*.json` are allowed.
  - `NOTICE.md` quotes the Ciqual attribution (ANSES, DOI 10.57745/RDMHWY, update 2025-11-03, Etalab 2.0) and lists the transformations (column subset, decimal comma, censored values → 0 with a flag, whitespace in names).
- [ ] AC9 Network isolation. `fetch(` appears only in `scripts/foods/cli.ts` (a test greps `scripts/foods/**`). Tests and CI never download. `foods fetch` writes only to `.cache/foods/raw/`, and only after the sha256 matches the pin in `sources.ts`. A mismatch exits 1 and writes nothing. The CLI takes no path arguments, so it never reads `data/`.
- [ ] Privacy: global reference data with no person, household or plan data. Issues and CLI output carry only source codes, keys and counts.
- [ ] pt-PT copy / a11y: no UI. CLI output is developer tooling, in English. Source `name`s stay in the source language and are never shown in the UI, which uses catalog names. The attribution screen is 021b.
- [ ] Token budget (if MCP): N/A.

## Design
- **Dependency**: `read-excel-file@9.3.20` (exact pin), as a devDependency of `@prato/app`. `scripts/foods/xlsx.ts` `readGrid(input: string | Uint8Array, sheet: string): Promise<Grid>`, where `Grid = readonly (readonly Cell[])[]` and `Cell = string | number | boolean | Date | null`, is its only importer. Use `readSheet` from `read-excel-file/node` and check it against the package README.
- **Domain (pure)**, in `packages/domain/src/foods/`:
  - `types.ts`: `CensoredValue = 'trace' | { readonly lt: number }`. `ImportedRow { code; name; nutrients; censored?: Partial<Record<NutrientKey, CensoredValue>>; fromMlDensity?: number }`. `ImportedSourceTable extends SourceTable { columns: Record<NutrientKey, string>; file: { name; sha256 }; rows: ImportedRow[] }`. It is structurally a `SourceTable`, so `buildFoods` needs no change.
  - `bounds.ts`: add `sourceNameMaxLength: 200` and `codePattern`.
  - `validate.ts`: `validateSourceTable`, plus the `validateCatalog` additions from AC7.
- **Scripts** (`apps/app/scripts/foods/`):
  - `cells.ts`: `parseCell`, `normaliseHeader`, and `cleanSourceName` (collapse whitespace, then trim; Ciqual names contain `\n`).
  - `sources.ts`: `SOURCES['ciqual' | 'insa-tca']`, each with `url`, `sha256`, `sheet`, `headerRow`, `version`, `licence`, `attribution`, `out`, `codeHeader`, `nameHeader`, `columns` and an optional `perMl { header, value }`.
    - Ciqual: url `https://entrepot.recherche.data.gouv.fr/api/access/datafile/666260` (it redirects to an INRAE S3 host); sha256 `5555c572fa3735991298d832d0427788fa69a11b4fd20a5d580d58942369fbb0` (Dataverse MD5 `0d9758ce23f3f13dd63a005bc1bb4f2c`); version `2025-11-03`; `out: content/foods/sources/ciqual-2025.json`.
    - INSA: url `https://portfir.insa.min-saude.pt/wp-content/uploads/2025/11/insa_tca.xlsx`; sha256 `155d233b6e16e21848d766bb9a13c1965b8c990b6cd8e69e3f39f4df75c066ca`; version `7.1-2026`; attribution as quoted in ADR-015; `out: .cache/foods/insa-tca-7.1-2026.json`.
    - The planner checked both pins on 2026-11-30. The implementer re-verifies them.
  - `adapt.ts`: `adaptGrid(grid, config, catalog)` returns `Result<ImportedSourceTable, ImportIssueCode>`, carrying ADR-017 `Issue`s. It is generic over the config, so INSA and Ciqual differ only in `sources.ts`.
  - `serialise.ts`: `serialiseTable`, for the AC5 one-row-per-line layout.
  - `cli.ts` has three commands:
    - `fetch <source>`: network.
    - `import <source> [--review]`: offline. It reads `.cache/foods/raw/<source>.xlsx` and `content/foods/catalog.json`, then writes atomically (temp file + rename). It prints counts. `--review` prints `id | catalog name | source name | kcal P C F` to stdout.
    - `find <source> <text>`: prints up to 20 `code | name` matches through 021's `normaliseName`, to help curate refs.
  - `run.ts`: runnable as `node scripts/foods/run.ts`. It bundles `cli.ts` with esbuild (already a devDependency, as in `vercel-output.ts`) to `.cache/foods/cli.mjs` and runs it. A bundle is needed because Node cannot resolve the domain's extensionless imports.
  - `package.json` script: `"foods": "node scripts/foods/run.ts"`.
- **Content**: Ciqual and INSA codes are added to `catalog.json` `refs` by hand, using `find` and `--review`. `sources/ciqual-2025.json` is generated, one row per line, and listed in `.prettierignore`. `NOTICE.md` is updated as in AC8.
- **API / MCP / DB / UI**: none. Server loading comes with 025a/021b.
- **Docs**: `docs/RUNBOOK.md` gets "Refreshing food sources" (fetch → import → review → PR; a new upstream file means a new pin in a PR). Also update `docs/domain-model.md`, `docs/progress.md`, and the ADR below.
- **Size**: about 330 lines of source and 270 of tests, excluding the generated JSON and the one-line-per-entry `refs` data edits. If the diff goes over ~650 lines, move the INSA config, the per-ml rule and the INSA refs to 021b.

## Test plan
- **Property tests** (fast-check, seeded, ≥ 200 runs):
  - C1: for any finite number ≥ 0, formatted with `.` or `,` and padded with whitespace, `parseCell` gives that number.
  - C2: an unknown token in any case or padding gives `null`, never 0.
  - C3: a trace or `<x` token gives 0 with the matching censored value.
  - C4: arbitrary other strings give `badCell` and never throw.
  - A1: permuting grid rows or catalog entries gives byte-identical `serialiseTable` output.
  - A2: the output codes equal the referenced codes.
  - A3: `validateSourceTable(adapt(...))` passes for any valid synthetic grid.
  - A4: every `censored` key has value 0.
- **Golden mapping tests** (synthetic grids built in memory):
  - One Ciqual-layout grid, using the real header strings (including the `\n` and `/` forms) with invented values and names (`Aliment synthétique A`). It covers a comma decimal, `-`, `traces` and `< 0,5`.
  - One INSA-layout grid, with numeric cells, an empty cell, and one `Bebidas alcoólicas` row with a density.
  - For each, assert deep equality with a hand-written expected `ImportedSourceTable`, plus the exact `serialiseTable` string.
  - Every failure code in AC2–AC4 also gets a test: missing or duplicate column, missing sheet, `unknownCode`, `duplicateCode`, `badCell`, `badName` (with `‮`) and `needsDensity`.
- **Reader smoke** (`xlsx.test.ts`): a stored-zip helper (`node:zlib` `crc32`, about 30 lines) builds a 2-row synthetic xlsx in memory, with shared strings, a number cell and an empty cell. `readGrid` must return the expected grid. This catches Dependabot API changes.
- **Domain**:
  - `validateSourceTable` gets one example test per AC7 code.
  - `validateCatalog` gets tests for `badText` (`\n`, `​`) and `badRef`.
  - `test/content-foods.test.ts` covers AC8.
  - A `cli`-free test greps for `fetch(` (AC9) and checks that `SOURCES['insa-tca'].out` starts with `.cache/`.
- **Contract and E2E**: none. Domain coverage stays at or above 90%.

## Out of scope
- The INSA build-time fetch, server bundling and the "Fontes" screen (021b).
- USDA and OFF adapters.
- Nutrients beyond the 11 `NutrientKey`s.
- Fuzzy auto-matching of refs: codes are curated by hand, and `find` only lists candidates.

## Risks / notes
- **Wrong code mapping** is the main risk. Reviewers check `--review` output and the `name` on each committed row. The ±10% plan tolerance does not hide a wrong food, so 025a's golden tests should use foods whose values are known.
- Upstream re-publishes change the sha256. `fetch` then fails closed, and the update needs a PR that changes the pin and the version.
- The INSA terms allow use with attribution. Only codes are committed, which ADR-015 allows. Never commit `.cache/` and never read `data/`.

### Proposed ADR (implementer adds it with the next free number): "Food import: xlsx reader, value mapping and committed Ciqual subset"
- **Decision**: parse with `read-excel-file` 9.3.20, pinned exactly, as a devDependency (MIT; released 2026-11-19 with several releases that month; 4 runtime deps: `saxen`, `fflate`, `worker-f` and `unzipper-esm`, all MIT; ~2.6 MB unpacked). `xlsx.ts` is its only importer.
  - Unknown values are `null`, never 0. Left-censored values (`traces`, `<x`) take their lower bound, 0, and keep a `censored` flag. FAO/INFOODS practice treats trace as 0 in intake calculations, and the effect is bounded by the stated limit of quantification (typically ≤ 0.5 g/100 g). Mapping them to null would drop about 13% of Ciqual foods, including meats whose carbs are `traces`, because the required nutrients would then be missing.
  - Ciqual protein uses the Jones factor (Ciqual's reference value), paired with its matching "N x Jones, avec fibres" energy so that protein and energy are consistent.
  - Output is deterministic and timestamp-free, with sha256-pinned raw files and fail-closed import. Each committed row keeps its source name for review.
- **Alternatives**:
  - SheetJS `xlsx` from npm (0.18.5, unchanged since 2022, with CVE-2023-30533 and CVE-2024-22363 fixed only in CDN builds): rejected.
  - `exceljs` (21.8 MB, 9 deps, no release since 4.4.0 in 2023-10): rejected.
  - A hand-written OOXML reader on `fflate`: more owned parsing code. Rejected.
  - Ciqual's XML files (69 MB) plus a reader for INSA: two parsers. Rejected.
  - Mapping censored values to null: rejected, for the reason above.
