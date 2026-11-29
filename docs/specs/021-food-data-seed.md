---
id: 021
slug: food-data-seed
milestone: M2
critical: false        # data model + validation only; the nutrition math that drives recommendations is 025a (critical)
deps: [020]
blocked_on: ""
---

# 021 — Food catalog: model, bounds, sources and exchange mapping

## Goal
Derived targets (025a), recipes' exchanges per serving (026) and the planner (030) need one trusted food table: per-100 g nutrients that are bounds-checked, labelled with their source, and named in pt-PT. They also need a way to link the dietitian's free-text equivalents ("arroz cozido 110 g") to those foods. This item adds a pure food model and validator to `packages/domain`, plus a committed catalog of generic foods with exchange categories, licensed per ADR-015. Nutrient values arrive through the import scripts in 021a (Ciqual, committed) and 021b (INSA TCA in production, never committed). Here they appear only in synthetic fixtures.

## Acceptance criteria
- [ ] AC1 Valid table. Given any `FoodTable` built by the arbitrary within `FOOD_BOUNDS`, When `validateFoodTable(table)` runs, Then `ok === true` with no errors.
- [ ] AC2 Bounds. Given a nutrient that is NaN or ±Infinity (`notFinite`), or negative or above its bound (`outOfBounds`), Then `ok === false` with an issue at that path (e.g. `foods[3].nutrients.proteinG`). The bounds are: grams fields in [0, 100]; `energyKcal` in [0, 900]; `sodiumMg` in [0, 40000]. Given a required nutrient (`energyKcal`, `proteinG`, `carbsG`, `fatG`, `fibreG`) that is `null`, Then the code is `missingRequired`. Optional nutrients may be `null`, which means unknown and is never treated as 0.
- [ ] AC3 Consistency errors. Given protein + carbs + fat + fibre + water + alcohol (non-null terms) > 105 g, Then `massOver100`. Given sugars > carbs + 0.5 g, or saturated fat > fat + 0.5 g, Then `partExceedsWhole`.
- [ ] AC4 Warnings never block. Given `energyKcal` differs from the EU 1169/2011 Atwater energy (4·P + 4·C + 9·F + 2·fibre + 7·alcohol) by more than max(15 %, 15 kcal), Then warning `energyMismatch`. Given `saltG` and `sodiumMg·2.5/1000` differ by more than max(10 %, 0.05 g), Then `saltSodiumMismatch`. `ok` stays `true`.
- [ ] AC5 Catalog structure. `validateCatalog(entries)` reports each of these with its own code:

  | Problem | Code |
  |---|---|
  | id not matching `^[a-z0-9-]{1,40}$` | `badSlug` |
  | duplicate id | `duplicateId` |
  | blank name | `blank` |
  | name or alias longer than 80 chars | `tooLong` |
  | two entries sharing a normalised name or alias | `aliasClash` |
  | unknown `category` | `unknownCategory` |
  | `densityGPerMl` outside [0.3, 2.0] | `outOfBounds` |
  | `basis: 'ml'` without a density | `missingDensity` |
  | any key outside the schema, e.g. `nutrients` | `unknownKey` |

  The last rule keeps nutrient values out of the committed catalog, as ADR-015 requires.
- [ ] AC6 Per-100 g. Given values on a basis of `b` g, `per100g(values, { grams: b })` multiplies every non-null value by 100/b. Given a basis of 100 ml and a density `d`, `per100g(values, { ml: 100, densityGPerMl: d })` divides by `d`. Null stays null. A non-positive or non-finite basis or density returns `{ ok: false, error: 'badBasis' }`.
- [ ] AC7 Source labels. Given catalog entries with `refs` and tables in preference order (`insa-tca` > `ciqual` > `usda-fdc`), When `buildFoods(catalog, tables)` runs, Then each food takes **all** its nutrients from the first table with a matching code. Its `source` is `{ source, version, code }`, and that table's `licence` and `attribution` are non-blank. Entries with no matching row are returned in `missing` as ids. No food mixes nutrients from two sources.
- [ ] AC8 Exchange mapping. Given plan groups (020 `ExchangeGroup[]`) and the catalog, When `matchEquivalents(groups, catalog)` runs, Then:
  - It sets `foodId` only when the equivalent's normalised `food` (case, diacritics, punctuation and whitespace folded) equals exactly one entry's normalised name or alias.
  - It keeps an existing `foodId` that is in the catalog, and reports one that is not as `unknownFoodId`.
  - It never changes `food`, `grams`, `measure`, ids or order (plan authority, safety 2).
  - It returns `coverage { total, mapped, unmappedPaths }`.
- [ ] AC9 Committed content. `content/foods/catalog.json` validates with no errors. Every `ExchangeCategory` except `other` has ≥ 5 foods. The synthetic exchange-list fixture maps at ≥ 95 % coverage. No committed catalog entry carries nutrient values. `.gitignore` ignores `/.cache/`.
- [ ] Privacy: the catalog is global reference data with no `personId` or household data. `matchEquivalents` is pure. Its issues and coverage carry only codes, paths and counts, never plan text (the same rule as 020 P4), so logs cannot leak a person's plan.
- [ ] pt-PT copy / a11y: food `name`/`aliases` are European Portuguese (AO90, metric). They are reference data, not UI copy, so they live in `content/`, not in the i18n catalog. There is no UI here; attribution copy ("Fonte: …") lands in the pt-PT catalog with 021b.
- [ ] Token budget (if MCP): N/A, since this item has no MCP change. Ids of ≤ 40 chars and names of ≤ 80 chars bound what later digests (022, 035) quote.

## Design
- **Domain (pure)**, new folder `packages/domain/src/foods/`:
  - `types.ts`:
    - `NutrientKey` covers `energyKcal`, `proteinG`, `carbsG` (available, excluding fibre, as INSA and Ciqual report it), `fatG`, `fibreG`, `sugarsG`, `saturatedFatG`, `saltG`, `sodiumMg`, `waterG` and `alcoholG`.
    - `Nutrients = Readonly<Record<NutrientKey, number | null>>` (per 100 g of edible part). `REQUIRED_NUTRIENTS` lists the five required keys.
    - `ExchangeCategory`, based on the Roda dos Alimentos groups (DGS): `cereals-tubers | vegetables | fruit | dairy | meat-fish-eggs | legumes | fats-oils | other`.
    - `FoodSourceId = 'insa-tca' | 'ciqual' | 'usda-fdc'`.
    - `CatalogEntry { id; name; aliases; category; basis: 'g' | 'ml'; densityGPerMl?; refs: Partial<Record<FoodSourceId, string>> }`.
    - `SourceTable { source; version; licence; attribution; rows: { code; nutrients }[] }`.
    - `Food = CatalogEntry & { nutrients; source: { source; version; code } }`.
    - `FoodIssue { code; path; params?: Record<string, number> }` and `FoodValidationResult { ok; errors; warnings }`. These have the same shape as 020's `Issue` but are declared locally, so 021 does not depend on 020's internals.
  - `bounds.ts`: `FOOD_BOUNDS`, one const holding every limit above, which tests and 021a read.
  - `validate.ts`: `validateNutrients(n, path)`, `validateCatalog(entries)`, `validateFoodTable(table)`. Each reports all issues in deterministic order.
  - `normalise.ts`: `per100g`, `normaliseName` (NFD, strip combining marks, lower-case, fold punctuation and whitespace).
  - `build.ts`: `buildFoods(catalog, tables)` returns `{ foods, missing }`. Every built food is revalidated.
  - `mapping.ts`: `matchEquivalents<G extends GroupLike>(groups: readonly G[], catalog)`. `GroupLike = { id: string; equivalents: readonly { food: string; foodId?: string }[] }` is structural, so 021 relies only on 020's `Equivalent.food` and optional `foodId` (020 AC/Design, "`foodId` is filled by 021/025a").
  - `index.ts`, re-exported from `src/index.ts`. Results use 020's `src/result.ts` `Result` if it has merged. Otherwise this item adds the same 3-line type there first.
- **Content**:
  - `content/foods/catalog.json`: about 150–200 generic foods typical of Portuguese exchange lists (raw and cooked forms are separate entries). `refs` are filled where the implementer can verify codes from the public source files kept in `.cache/`. 021a fills in the rest.
  - `content/foods/NOTICE.md`: per-source licence and attribution (Ciqual Etalab 2.0; INSA terms, values not redistributed; OFF ODbL, not used). It also says the catalog curation is MIT.
  - `.gitignore`: `/.cache/`.
- **API / MCP**: none. The server loading `content/foods` comes with its first consumer (025a/026). **DB**: none. **UI**: none (attribution screen in 021b).
- **Files**:
  - Source: `packages/domain/src/foods/{types,bounds,validate,normalise,build,mapping,index}.ts`, `src/index.ts`.
  - Tests: `src/foods/{validate,normalise,build,mapping}.test.ts`, `test/arbitraries/foods.ts`, `test/fixtures/synthetic-exchange-lists.ts`, `test/content-foods.test.ts`.
  - Docs: `docs/domain-model.md` (Food = catalog entry plus single-source nutrients), `docs/backlog.md`, `docs/progress.md`. ADR-015 was already written by the planner.
  - Estimate: about 300 lines of source and 300 of tests, excluding `catalog.json`.

## Test plan
- **Property tests** (fast-check, seeded, ≥ 200 runs each):
  - P1 validity: an arbitrary valid table gives `ok` with no errors (AC1).
  - P2 single-fault injection: one fault from a catalog (each AC2, AC3 and AC5 case) gives the expected `code` + `path`. Faults that were not injected give no errors.
  - P3 per-100 g: scaling is linear. Converting basis b and back is the identity within 1e-9. Nulls are preserved. With a density of 1, ml equals g.
  - P4 mapping preserves the plan: the output equals the input with `foodId` removed. `mapped + unmapped = total`. Running it again is idempotent. It is deterministic. Deep-frozen input never throws. `"§"`-prefixed plan strings never appear in the coverage/issues JSON.
  - P5 single source: each built food's nutrients deep-equal the row of exactly one table, namely the first in preference order that has its code.
  - P6 `normaliseName` is idempotent and invariant under case and diacritics (`"Pão"` ≡ `"pao"`).
- **Example tests**:
  - Atwater warning at exactly the 15 % boundary, salt/sodium boundary, and an alcoholic drink per 100 ml with density.
  - `unknownKey` when `nutrients` is placed in a catalog entry, and `aliasClash` from normalisation (`"Grão-de-bico"` vs `"grao de bico"`).
  - `content-foods.test.ts`: the committed catalog validates clean, meets the category minimums and fixture coverage, and `.gitignore` contains `/.cache/` (AC9).
- **Contract tests**: none (no API/MCP). **E2E**: none (no UI). Domain coverage stays ≥ 90 % (target 100 % for `foods/`).

## Out of scope
- The import scripts, the xlsx reader dependency and the committed Ciqual values (021a). INSA values in production and the "Fontes" attribution screen (021b).
- Nutrient totals per portion and derived targets (025a, critical). Recipes (026). Products, barcodes and OFF (041 / v2).
- Fuzzy matching. Unmapped equivalents are fixed by adding an alias in a PR or by choosing a food in the 023 editor.

## Risks / notes
- **Assumption (020 still awaiting approval, #7)**: 021 relies only on `ExchangeGroup { id, equivalents: { food, foodId? }[] }`. Renames elsewhere in 020 do not affect it. If 020 drops `foodId`, `matchEquivalents` returns a `foodId` side map instead, with the same ACs. Spec 020 names its ADR "ADR-011", which is already taken, so it must use the next free number.
- **Licences (ADR-015)**:
  - INSA permits use with a visible source but does not grant redistribution, so no INSA value is ever committed.
  - Ciqual (Etalab 2.0) and USDA (CC0) may be committed with attribution.
  - OFF (ODbL share-alike) stays out of this table.
  - The owner may email INSA (non-blocking) to allow committing a subset later.
- Never read `data/`. The implementer may download the public INSA/Ciqual files into `.cache/` only, to look up codes; nothing from them is committed except codes.
- Bounds are a plausibility net, not dietetic advice. A real food that trips one needs an ADR to change `FOOD_BOUNDS`, not a bypass.
- Size: if the diff exceeds ~650 lines, move `build.ts` + P5 to 021a.
