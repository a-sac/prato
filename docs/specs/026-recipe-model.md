---
id: 026
slug: recipe-model
milestone: M2
critical: false        # pure model + validation; household data; the plan maths on recipes is 030 (critical)
deps: [021]
blocked_on: ""
---

# 026 — Recipe model, allergen derivation and the household repertoire

The full item is about 1,700 changed lines, so it is split in three (proposed; the loop updates the backlog). **026** (this spec, ~650 lines): the pure recipe model, validation, unit→grams hooks, allergen derivation, ingredient→food mapping and the planner view. **026a** (deps 026, 012): `recipe` table, storage and `/api/recipes`. **026b** (deps 026a, 002a): "Receitas da casa" screens. Designs for 026a/026b are settled below.

## Goal
The planner (030) needs ≥ 70% dishes the household already cooks, with their time, equipment, allergens and ingredients as plan-mappable grams, and 031/034/040 need quantities and steps (with a Bimby variant) to cook and shop. This item gives one validated, pure recipe shape that the household repertoire (026a), the bank (027), onboarding (028) and Claude (`recipes` tool) all share, so the server, not the model or the form, decides what a recipe contains (CLAUDE.md rule 2).

## Acceptance criteria
- [ ] AC1 Shape. `validateRecipe(input: unknown, foods: RecipeFoods)` is total (never throws) and returns 020's `ValidationResult` shape `{ ok, errors, warnings }` with `Issue<RecipeIssueCode>` (code, path, numeric params only). Unknown keys anywhere → one `unknownKey` at that object. `RecipeContent` is `{ v: 1; name; servings; meals: Meal[]; totalMinutes; activeMinutes; effort: 'easy' | 'medium' | 'involved'; equipment: Equipment[]; protein: RecipeProtein; tags: RecipeTag[]; ingredients: Ingredient[]; steps: string[]; bimby?: { steps; totalMinutes; activeMinutes }; notes?; source?: { label; url? } }`.
- [ ] AC2 Bounds (`RECIPE_BOUNDS`, one const). `servings` int 1–50; `totalMinutes` int 0–600, `activeMinutes` int 0–`totalMinutes` (`activeOverTotal`), same for `bimby`; 1–60 ingredients; 1–40 steps (same for `bimby.steps`); ≤ 20 tags; `qty` for `g`/`ml` in (0, 5000], for `unit` in (0, 100] with step 0.25; `gramsEach` in [1, 2000]; converted grams ≤ 5000. Codes as ADR-017 (`outOfBounds`, `badStep`, `notFinite`, `tooMany`, `badShape`); duplicate list entries → `duplicate`; `meals` empty and no `breakfast`/`snack` tag → `noMeal`.
- [ ] AC3 Plain text. `name`, ingredient `name`, `source.label` are single-line (1–80 chars); each step is 1–600 chars and `notes` ≤ 1000, and both may contain `\n` only. Every string uses 020a's rule via `isPlainText` (`src/text.ts`): an unsafe character, a lone surrogate, `\r`, a tab, or `\n` in a single-line field → exactly one `badText` at that path, checked before `blank`/`tooLong`; leading/trailing whitespace → `badShape`. `source.url` must start with `https://`, ≤ 300 chars, no whitespace (`badUrl`). Nothing is stripped: 026a's parser turns `\r\n` into `\n` and trims before validating.
- [ ] AC4 Vocabularies. `equipment` ⊆ 029's `EQUIPMENT` (imported, not redefined); `meals` ⊆ `Meal`; `protein` ∈ `RECIPE_PROTEINS` = 030's nine values; tags ⊆ `RECIPE_TAGS` (slugs matching 020's `PLAN_BOUNDS.slug`, so plan `count` rules can name them): `packable, freezes, batch, breakfast, snack, soup, salad, pasta, rice, oven-baked, grilled, stewed, fried, raw, vegetarian, vegan, spicy`. Protein tags (`fish, seafood, poultry, red-meat, pork, eggs, legumes, dairy`) are derived from `protein`, never stored (`derivedTag`). Else `unknownValue`.
- [ ] AC5 Ingredients. `Ingredient { key; name; qty: number | null; unit: 'g' | 'ml' | 'unit'; foodId?; gramsEach?; contains?: Sensitivity[] }` (031 A2). `key` is a slug unique in the recipe (`duplicate`). `qty: null` = "q.b.". A `foodId` absent from `foods` → `unknownFoodId`. With a `foodId` and a quantity, grams must be computable (`notConvertible`): `ml` needs the food's density, `unit` needs `gramsEach`. Without a `foodId`, `contains` is required (`[]` allowed, `missingContains`): a free-text ingredient must state its allergens. Warning (never blocks): `qbCounted` when a q.b. ingredient maps to a non-`other` category (it counts as 0 g for the plan).
- [ ] AC6 Grams hook. `ingredientGrams(ing, food?)`: `g` → qty; `ml` → qty × density (the food's; 1.0 when there is no `foodId`); `unit` → qty × `gramsEach`; q.b. or not computable → `undefined`. Grams are edible grams per recipe yield. 040 owns kitchen measures and pack conversions and calls this hook.
- [ ] AC7 Allergens. `recipeContains(content, foods)` = sorted union over ingredients of the food's `contains` and the ingredient's own `contains`, in `SENSITIVITIES` order. It is derived on every read, never stored, so a change to the allergen map reaches every recipe. An ingredient's own list can only add to its food's, never remove.
- [ ] AC8 Allergen map. `content/foods/allergens.json` (`{ [foodId]: Sensitivity[] }`) has an entry for **every** catalog id (`[]` = reviewed, none). `validateAllergenMap(map, catalog)` reports `missingFood`, `unknownFoodId`, `unknownValue`, `duplicate`. `recipeFoods(catalog, map)` builds `RecipeFoods = ReadonlyMap<id, { category; densityGPerMl?; contains }>`. When in doubt a food is tagged (e.g. dairy → `milk` + `lactose` unless the entry is lactose-free).
- [ ] AC9 Food mapping. `matchIngredients(content, catalog, foods)` sets `foodId` only when the ingredient has none, its normalised name (021 `normaliseName`) equals exactly one entry's name or alias, and the result stays valid (AC5). It never changes any other field or order, is idempotent, and returns `coverage { total, mapped, unmappedPaths }`. Valid in → valid out.
- [ ] AC10 Per serving. `servingSummary(content, foods)` returns `{ gramsByCategory: Record<ExchangeCategory, number>, unverifiedGrams, qbCount }` per serving (grams / `servings`). It is recipe data, not a person's plan; the plan-specific exchange maths stays in 030's `recipePortions`.
- [ ] AC11 Planner view. `toPlannerRecipe({ id, content, known }, foods)` returns 030's `PlannerRecipe` exactly: `meals`, minutes and `equipment` from the main version (not `bimby`), `contains` from AC7, `tags` = stored ∪ the derived protein tag, `ingredients: { key, foodId?, grams? }[]` from AC6. `recipePool({ household, bank }, foods)` returns `{ recipes, skipped }`: household rows give `known: true`; bank recipes give `known: false` and are dropped when a household row has that `bankId`; invalid content is skipped and counted (never thrown), ids sorted.
- [ ] Privacy: recipes are household data. No function here takes a person, a plan or a sensitivity profile; issues, coverage and `skipped` carry only codes, paths and counts, never recipe text (a `"§"`-marked name or step never appears in any output except the value itself). Diet interpretation (portions, fit, compliance) happens only in 030/031.
- [ ] pt-PT copy / a11y: no UI here. `RECIPE_ISSUE_CODES`, `RECIPE_TAGS`, `RECIPE_PROTEINS`, `SENSITIVITIES` are exported `const` tuples so 026b's catalog test checks completeness. Food names and allergen lists are reference content (`content/`), not UI copy.
- [ ] Token budget: N/A (no MCP). Bounds cap a recipe at ~25 KB; the future `recipes` digest quotes name, minutes and tags only.

## Design
- **Domain (pure)**, new `packages/domain/src/recipes/` plus `src/sensitivities.ts` (exactly 030's definition: the 14 EU 1169/2011 Annex II allergens + `lactose`, `SensitivityLevel`; 030 then imports it):
  - `types.ts` (`RecipeContent`, `Ingredient`, `RecipeFoods`, `PlannerRecipe` as specified in 030, which 030 imports instead of redeclaring), `bounds.ts`, `validate.ts`, `grams.ts` (AC6), `allergens.ts` (AC7–AC8), `mapping.ts` (AC9, reuses 021's normalised-name index), `summary.ts` (AC10), `pool.ts` (AC11), `index.ts`; re-exported from `src/index.ts`.
  - Reuses `Issue`/`Result` (ADR-017), `isPlainText` (020a), `EQUIPMENT`/`Meal` (029), `CatalogEntry`/`ExchangeCategory`/`normaliseName` (021). If 020a has not merged, this PR adds `src/text.ts` exactly as 020a specifies plus `isPlainText(s, { multiline: true })` (allows `\n` only), which 020a's `notes` decision reuses.
- **Content**: `content/foods/allergens.json` and a NOTICE line (Annex II basis, curated, MIT).
- **API / MCP / DB / UI**: none (026a/026b).
- **Files**: sources above (~330 lines); tests `recipes/{validate,grams,allergens,mapping,pool}.test.ts`, `recipes/recipes.property.test.ts`, `test/arbitraries/recipes.ts` (synthetic `r-001…`, foods `f-…`), `test/content-allergens.test.ts` (~330 lines). Docs: `domain-model.md` (Recipe line), `progress.md`, `backlog.md`.

### Decided for 026a (persistence + API, deps 026, 012; not critical: create-only migration, household scope)
- **Table** `recipe` (scope `household` in `TABLE_SCOPE`, reachable only through `sdb.shared`; `ROW_ARBITRARIES` entry so 012's P7 covers it): `id uuid pk`, `household_id` FK CASCADE, `content jsonb NOT NULL` (always `validateRecipe`-clean), `name_key text NOT NULL` (`normaliseName(name)`), `origin text NOT NULL DEFAULT 'own' CHECK IN ('own','bank','claude')`, `bank_id text NULL CHECK (bank_id IS NULL OR origin = 'bank')`, `rev int NOT NULL DEFAULT 1`, `archived_at timestamptz NULL`, timestamps. Partial unique indexes on `(household_id, name_key)` and `(household_id, bank_id)` `WHERE archived_at IS NULL`. Generated with `pnpm db:generate --name recipe`; `check-migrations` clean.
- **Known** = an unarchived row of the household. Archive (soft delete) keeps old weeks and logs resolvable; archived rows are never planner input. A bank recipe is copied into a row on add (snapshot; 027 adds `POST /api/recipes { fromBank }`), so edits stay local.
- **Routes** `server/routes/recipes.ts` behind `requireScope`, `cache-control: no-store`, 64 KB body cap (413):
  - `GET /api/recipes` → `{ items: [{ id, name, tags, totalMinutes, effort, hasBimby, origin, rev }] }` (unarchived, by `name_key`).
  - `GET /api/recipes/:id` → `{ recipe: { id, rev, origin, archived, content, derived: { contains, coverage } } }`.
  - `POST /api/recipes { content }` → 201 `{ id, rev: 1 }`; the server runs `matchIngredients` then `validateRecipe`.
  - `PUT /api/recipes/:id { content, rev }` → 200 `{ rev }`; compare-and-swap on `rev`.
  - `DELETE /api/recipes/:id` → 204 (archive, idempotent); `POST /api/recipes/:id/restore` → 200.
  - Errors `{ code }`: 400 `INVALID_RECIPE` with `issues` (codes/paths only); 404 `RECIPE_NOT_FOUND` (unknown, malformed or another household's id: byte-identical); 409 `RECIPE_NAME_TAKEN`, `RECIPE_STALE`, `RECIPE_LIMIT` (800 unarchived, so pool + bank ≤ 030's 1,000).
- `server/foods/catalog.ts` loads `catalog.json` + `allergens.json` once (021's "first consumer" note) and builds `RecipeFoods`.
- Tests: contract (every route and error, CAS race → one 409, restore into a taken name → 409), privacy (H1 A/B both read and edit the same rows; C gets 404 on every H1 id; DB snapshot diff shows only H1 `recipe` rows changed), migration lint. ~550 lines.

### Decided for 026b (screens, deps 026a, 002a)
- Routes `/receitas` ("Receitas da casa": search by name, count, empty state with "Adicionar receita"), `/receitas/nova`, `/receitas/$id` (servings, time, effort, equipment, "Contém: …", ingredients, steps; a "Passos Bimby" toggle when present), `/receitas/$id/editar`. Entry points: a "Receitas" link in the Semana header and Eu → "Receitas da casa" (bottom nav unchanged, screens.md).
- Editor: food autocomplete from the lazily loaded catalog (names/aliases only); unit select g / ml / un. / q.b.; "peso de cada unidade (g)" when needed; free-text ingredients require an explicit allergen choice ("Sem alergénios" or chips); steps as textareas with move up/down buttons (no drag); Bimby section toggle. Issue codes map to neutral pt-PT messages; `RECIPE_STALE` → "Esta receita foi alterada entretanto. Recarrega para ver a versão mais recente."
- Archive shows "Receita removida" with "Desfazer" (restore). Loading/empty/error/offline (read-only from cache, save disabled). 44 px, 360 px, axe clean. E2E: create → view → edit → archive → undo; two contexts: the partner sees and edits the owner's recipe; a stale save shows the 409 copy. ~550 lines.

## Test plan
- **Property tests** (fast-check, fixed seed, ≥ 200 runs):
  - V1 validity: `validRecipeArb` → `ok`, no errors; V2 single-fault injection (each AC2–AC5 code) → exactly that code at that path; V3 any JSON value → never throws; frozen inputs OK.
  - T1 plain text: `unsafeCodePointArb` (020a) in any text path → one `badText`; `\n` accepted in steps/notes, rejected in names; no `"§"` in issues.
  - G1 `ingredientGrams` is linear in `qty`; `undefined` iff q.b. or not computable; never above the bound on valid content.
  - A1 allergens: monotone (adding an ingredient or a sensitivity never removes one); equals the union of per-ingredient sets; independent of ingredient order; a food's allergens always appear.
  - M1 mapping: output equals input except added `foodId`s; idempotent; `mapped + unmapped = total`; valid in → valid out.
  - P1 pool: every output satisfies `PlannerRecipe` bounds of 030 AC1; `known` iff household; a copied bank id never appears twice; order-invariant (shuffled inputs → deep-equal); per-serving grams in `servingSummary` × `servings` = Σ grams.
- **Example tests**: q.b. olive oil → `qbCounted` warning; ml of a food with no density → `notConvertible`; a free-text "molho de soja" without `contains` → `missingContains`; `fish` set as a tag → `derivedTag`; a Bimby variant whose times exceed bounds; the committed `allergens.json` covers every catalog id with valid values.
- **Contract / E2E**: none here (026a/026b). Domain coverage ≥ 90% (target 100% for `recipes/`).

## Out of scope
Persistence/API (026a), screens (026b), the bank content and `fromBank` (027), taste deck seeding (028), the MCP `recipes` tool (search/add; needs a backlog item, proposed with 035), plan-specific exchange portions (030), cook totals and kitchen rounding (031), kitchen measures and pack sizes (040), photos, links import (v2), per-ingredient Bimby quantities.

## Risks / notes
- **Allergen safety**: the planner's hard allergy exclusion (030) is only as good as `allergens.json` and the free-text declarations. Review the map entry by entry; a new catalog food fails `content-allergens.test.ts` until it has an entry. Gluten-free or lactose-free variants need their own catalog entries.
- **Tag vocabulary**: 022b's import prompt should list `RECIPE_TAGS` + protein tags, so rules like "sem fritos" become `tag: fried, max: 0`; a rule naming an unknown tag never matches (023 may warn).
- **Bimby**: the planner uses the main version only; a household with a Bimby but missing the main version's equipment does not get the dish (accepted for v1).
- Size: if the diff exceeds ~650 lines (excluding `allergens.json`), move `mapping.ts`/`summary.ts` (AC9–AC10, M1) to 026a, whose server is their first caller.
- Fixtures are synthetic. Never read `data/`; the owner's dish list enters through 028 at runtime.

## Proposed ADR (next free number)
**Recipe model and household repertoire.** Decision: one pure `RecipeContent` (closed vocabularies; `EQUIPMENT` from 029; `SENSITIVITIES` from 030) validated server-side and stored as a jsonb document in a household-scoped `recipe` table (one row per recipe, `rev` compare-and-swap, soft archive); "known" = an unarchived household row; bank recipes are copied on add; allergens are derived on read from a committed per-food allergen map that covers every catalog food, plus explicit declarations for free-text ingredients; units are `g`/`ml`/`unit` with a `gramsEach` hook (040 extends); the Bimby variant is an alternative step list over the same ingredients; tags are slugs usable as plan count-rule subjects, with protein tags derived. Why: one shape for app, bank, onboarding and Claude; allergen safety can't be forgotten per recipe; jsonb keeps ingredients and steps in one validated unit. Alternatives: normalised ingredient/step tables (more migrations, no query need); allergens stored per recipe (stale when the map improves); allergens in `catalog.json` (reopens 021's `unknownKey` rule); free-form tags (rules could not rely on them).
