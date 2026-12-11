---
id: 040
slug: grocery-aggregation
milestone: M4
critical: false        # pure domain, no IO, no storage, no new read path, no auth; no nutrition math (amounts to buy, not intake); the private→household step (personal meals feed the shared list) was decided by the owner (ADR-020) and is made structural here: the output type has no member, meal key or plan field (property-tested). The trusted server read that gathers both members' weeks lands in 042 and reuses 033's `sdb.weekPlanning` pattern
deps: [030]            # 031's `groceryLines`/`kitchenStep` (done) are reused, not redefined
blocked_on: ""
---

# 040 — Domain: grocery aggregation, packs, aisles, staples

## Goal
Turn an approved week (030 cells + 031 household servings + 030b personal meals of both members) into one household shopping list: amounts summed per item across the week, converted to the unit the item is sold in, rounded to real pack sizes ("600 g de arroz" → 1 × 1 kg; ADR-022), grouped by aisle, with staples and what is already at home left out. The surplus per line is reported so 045 can count it as pantry. Pure TypeScript, injected data, zero tokens. It is the engine for 041–045 and 037's grocery diff. **Split** (≈ 1,250 changed lines in total): **040a** core aggregation, **040b** week → demand + privacy, **040c** reference content.

## Acceptance criteria
- [ ] AC1 Aisles (040a). `AISLES` is a closed `const` tuple in walking order, keys unique and ≤ 16 chars: `produce, bakery, butcher, fishmonger, deli, dairy, dryGoods, frozen, drinks, household, personalCare, other`. Keys are English identifiers (CLAUDE.md rule 5). The pt-PT labels are added to the catalog by 042 (planned: Frutas e legumes, Padaria, Talho, Peixaria, Charcutaria e queijos, Laticínios e ovos, Mercearia, Congelados, Bebidas, Casa e limpeza, Higiene, Outros).
- [ ] AC2 Item identity (040a). Given a demand with `foodId` present in `GroceryFoods`, its item is `food:<id>`. If the food has `buyAs`, the item is `food:<buyAs.foodId>`. A demand without `foodId` is `name:<normaliseName(name)>` (021's `normaliseName`), so "Ervas Aromáticas" and "ervas aromaticas" merge. A `foodId` not in the map is kept as `food:<id>` with aisle `other`, never dropped. Lines are keyed by (item, unit).
- [ ] AC3 Conversion (040a, `toBuyUnit`). Amounts are converted to the item's `buyUnit` (default: the catalog `basis`):
  - g↔ml uses the food's `densityGPerMl`.
  - unit→g uses the demand's own `gramsEach` first, then the food's `gramsEach`; g→unit uses the food's `gramsEach`.
  - `buyAs` converts to grams of the cooked food, multiplies by `factor` (raw needed per cooked gram, e.g. rice ≈ 0.4, grilled chicken ≈ 1.33), then converts to the target's buy unit. The target never has its own `buyAs` (040c validates).
  - A conversion that is impossible (no density, no `gramsEach`, unlinked item in another unit) is never guessed: that part becomes its own line in its own unit.
  - Given 300 ml of olive oil (density 0.91) with `buyUnit` `ml`, Then `need` is 300. Given 200 g of onion with `gramsEach` 150 and `buyUnit` `unit`, Then `need` is 4/3 and `buy` is 2.
- [ ] AC4 Packs (040a, `choosePacks(need, sizes)`). Given integer pack sizes (1–4 distinct, each 1–25 000), it returns the combination with `total ≥ need`, in this order of preference: smallest total, then fewest packs, then larger packs. 600 g with [1000] or [500, 1000] → 1 × 1000. 1 500 with [500, 1000] → 1 × 1000 + 1 × 500. 13 eggs with [6, 12] → 1 × 12 + 1 × 6 (18; same total as 3 × 6, fewer packs). Above `GROCERY_BOUNDS.exactMax` (200 000) it uses `ceil(need / largest)` × largest. Need is first rounded up to an integer after subtracting 1e-9, so float noise never adds a pack.
- [ ] AC5 Loose items (040a). A line with no packs is bought at `buyRound(need, unit)`: `unit` → `max(1, ceil(need − 1e-9))`; g/ml → rounded up to 031's `kitchenStep`. So `buy ≥ need` always, and `surplus = buy − need` is below one step.
- [ ] AC6 q.b. (040a). A demand with `qty: null`, or a non-finite or ≤ 0 amount (fail-visible, never dropped), goes to `toCheck` ("verificar em casa", ADR-086 Q1). It goes there only when no quantified demand exists for the same item. If one exists, the item appears only as a line.
- [ ] AC7 At home (040a). `onHand: ReadonlyMap<ItemKey, 'enough' | { qty, unit }>` is injected. Staples (028/045 configure them) are `'enough'`.
  - `'enough'` removes the item from `lines` and `toCheck` and lists it in `atHome`.
  - An amount is converted with AC3 and subtracted before packing: `covered = min(have, need)`. When `need` reaches 0, the item moves to `atHome`.
  - An unconvertible amount is ignored, so Prato buys rather than risk a missing ingredient.
  - Default `onHand` is empty. The domain has no built-in staples.
- [ ] AC8 Output (040a). `aggregateDemand(demand, foods, onHand): ShoppingList`, where `ShoppingList = { lines, toCheck, atHome }`.
  - `ShoppingLine = { item, foodId?, name, aisle, unit, need, covered, packs: {size, count}[], buy, surplus, cookedWeight, uses }`.
  - `name` is the catalog name, else the first-seen ingredient text, else the food id.
  - `uses` holds the sorted, unique recipe ids taken from demands that carry `use`.
  - `unconverted?: true` is set on every line of an item when at least one of its demands failed `buyAs`/unit conversion while another converted, so the failed amount is not in `need`. 042 should show it with the copy "confirmar quantidade". An item with no converted demand goes to `toCheck` as before.
  - Lines are sorted by aisle order, then `normaliseName(name)`, then `INGREDIENT_UNITS` order. `toCheck` and `atHome` are sorted by aisle, then name.
  - The function is deterministic and total, and it does not mutate its input.
  - Every demanded item appears in exactly one of `lines`, `toCheck` or `atHome`.
- [ ] AC9 Week demand (040b, `weekDemand(input): { demand, missingRecipes }`). Input is `{ from, meals, servings, personalMeals, recipes }`:
  - `from`: the injected date.
  - `meals`: 030 `PlannedMeal` (key, date, kind, eaters, recipeId, leftoverOf, unfilled).
  - `servings`: 031 `HouseholdServing`s of every member.
  - `personalMeals`: 030b `PersonalMeal`s of every member, flattened.
  - `recipes`: a map of `RecipeContent`.
  The rules:
  - **Each eaten serving is bought once.** A cell with a recipe and no `unfilled` contributes 031's `groceryLines(recipe, servingsOf(cell))`. Leftover cells count too, because their servings are eaten, so batch and leftover totals come out right (ADR-044). A cell with no matching servings falls back to one `{scale: 1, components: []}` per eater, so Prato buys rather than skips.
  - **Past days.** A cell counts only if the date of its leftover-chain root is ≥ `from`, since food cooked before `from` was already bought. A chain that loops or breaks uses the cell's own date.
  - **Personal meals.** A recipe meal uses `groceryLines(recipe, [{ scale: meal.scale, components }])`, where `components` come from a serving with the same key if one exists. Each item with a `foodId` adds `{ foodId, unit: 'g', qty: grams }`. Items with `foodId: null` are skipped, because plan text is private and never reaches the list. Unfilled meals and meals dated before `from` are skipped.
  - Unlinked ingredient lines carry the recipe ingredient's `name` and `gramsEach`.
  - `use` (the recipe id) is set **only** for `kind: 'shared'` cells. A recipe id that is not in `recipes` is skipped and counted in `missingRecipes`.
- [ ] Privacy (040b): a `ShoppingList` and a `Demand[]` hold no member id, meal key, date, slot, plan group id, equivalent index, scale or `kind`, by type and by property test (planted `§` markers never appear in the JSON). The output depends only on the multiset of servings and meals, so swapping which member owns a personal meal or a serving, or renaming member ids, leaves the output deep-equal. `uses` never contains the recipe of an individual cell, a lunch-box cell or a personal meal. No diet data (exchanges, compliance, targets) is an input. The other member's view (044) therefore shows only household data.
- [ ] AC10 Content (040c). `content/foods/grocery.json` has one compact line per catalog id: `{ aisle, buyUnit?, gramsEach?, packs?, buyAs?: { foodId, factor }, cookedWeight? }`. `validateGroceryContent(content: unknown, catalog)` is total and returns `{ ok, errors: FoodIssue[] }` with these codes: `badShape`, `unknownKey`, `missingFood`, `unknownFood`, `badAisle`, `badUnit`, `badPack` (not an integer, out of bounds, duplicate, or more than 4), `badFactor` (outside [0.2, 2]), `buyAsChain` (the target is itself, is missing, or has its own `buyAs`), `badGramsEach` (outside the `RECIPE_BOUNDS.gramsEach` range), and `unitNeedsGramsEach`. Separately, `groceryFoods(catalog, content): GroceryFoods` joins `name` and `densityGPerMl` from the catalog. The completeness test (`test/content-grocery.test.ts`, the same pattern as allergens) is green. Cooked entries with a raw catalog counterpart get `buyAs`, for example `arroz-cozido` → `arroz-cru` and `massa-cozida` → `massa-crua`. Entries without one get `cookedWeight: true`, but only where the cooked and raw weights differ by more than 20%. Factors and typical PT pack sizes are estimates, and their sources are noted in `content/foods/NOTICE.md`. No data from `data/` is used.
- [ ] pt-PT copy / a11y: N/A. There is no UI and no user-facing string. Aisle labels arrive with 042.
- [ ] Token budget: N/A, because there is no MCP change. 043 reuses `ShoppingList` for its brief digest.

## Design
- **Domain**, new module `packages/domain/src/grocery/`, re-exported from the package root:
  - `types.ts`: `Aisle`, `ItemKey`, `Demand`, `GroceryFood`, `GroceryFoods`, `OnHand`, `ShoppingLine`, `CheckLine`, `ShoppingList`.
  - `aisles.ts`: `AISLES`.
  - `bounds.ts`: `GROCERY_BOUNDS` with packs ≤ 4, size 1–25 000, factor 0.2–2 and `exactMax`.
  - `convert.ts`: `itemKeyOf`, `toBuyUnit`.
  - `packs.ts`: `choosePacks` (DP over integer totals up to need + largest − 1), `buyRound`.
  - `aggregate.ts`: `aggregateDemand`.
  - `demand.ts` (040b): `weekDemand`.
  - `content.ts` (040c): `validateGroceryContent`, `groceryFoods`.
  - Existing code is reused rather than duplicated: `groceryLines`/`ServedPart`, `kitchenStep` (servings), `normaliseName`, `FoodIssue` (foods), `IngredientUnit`/`RecipeContent`/`RECIPE_BOUNDS` (recipes), and `PlannedMeal`/`PersonalMeal` (planner). Input is `Demand = { foodId?, name?, unit, qty: number | null, gramsEach?, use? }`.
- **API / MCP / DB / UI**: none. 042 stores the list, does the trusted cross-member read (as 033b's `sdb.weekPlanning`), loads `grocery.json` next to `foodReference()`, and adds the strings. 043 adds the MCP digest, 045 the pantry storage that feeds `onHand`, and 061 the real store pack sizes, which replace `packs`.

## Test plan
- **Property tests** (fast-check, fixed seed, ≥ 200 runs, new `test/arbitraries/grocery.ts` reusing `servings.ts`/`planner.ts` arbitraries, synthetic ids only):
  - **Packs**:
    - The chosen packs cover the need, and the surplus is below the smallest chosen size.
    - On need ≤ 300 and sizes ≤ 60, an exhaustive brute-force oracle finds no combination with a smaller total, or with the same total and fewer packs.
    - `buy` is non-decreasing in need.
    - The result is deterministic.
    - Need = 0 gives no packs.
  - **Loose**: `buy ≥ need`, `buy − need <` one step, and `buyRound` is idempotent on its output.
  - **Aggregate**:
    - The result is invariant under permutation of the demand.
    - Splitting one demand into two that sum to it does not change `need`, up to 1e-9.
    - Adding demand never lowers any line's `need` or `buy`.
    - `need + covered` equals the converted sum.
    - Each item lands in exactly one of `lines`, `toCheck` or `atHome`.
    - `'enough'` empties the item's line, and adding `onHand` never raises a `buy`.
    - The input stays unchanged when deep-frozen.
  - **Conversion**:
    - A g→ml→g round trip is identity within 1e-9.
    - `buyAs` scales linearly in the cooked amount.
    - An impossible conversion keeps its own line.
  - **Week demand (040b)**:
    - The sum of demand per (food, unit) equals Σ over servings of `scale·qty/servings`, plus components, plus personal items, for counted meals only.
    - Raising `from` never adds demand.
    - Leftover roots before `from` drop the whole chain.
    - Privacy: no marker leaks, the output is invariant under member relabelling and ownership swaps, and `uses` ⊆ the recipes of shared cells.
  - **Content (040c)**: single-fault injection of about 12 mutators over a valid synthetic doc yields exactly that code and path, and `validateGroceryContent` never throws on arbitrary JSON.
- **Example tests**: the ADR-022 rice case, the AC3/AC4 examples, q.b. salt with a staple ending up in `atHome`, `arroz-cozido` 500 g → `arroz-cru` with factor 0.4 → 200 g → with synthetic packs [1000], 1 × 1 kg and 800 g surplus, and two members' shared and personal meals giving one line per food.
- **Coverage**: domain coverage stays ≥ 90%, and `purity-lint` stays green (no IO, clock or randomness).
- **Contract / E2E**: N/A here. They come with 042 and 044.

## Out of scope
Persistence, API and screens (042); the product catalog, non-food items and recurring items (041); MCP `shopping` (043); pantry storage and leftovers as on-hand items (045/050); prices, store-specific pack sizes and the cheapest-pack choice (060/061); per-store aisle order; edible-portion or waste factors; manual items merging with generated ones (042); 037's grocery diff, which is `aggregateDemand` before and after the change.

## Risks / notes
- Yield factors and typical pack sizes are estimates. A wrong factor over- or under-buys, but it never affects nutrition. Rounding always goes up, toward buying, and 061 brings real sizes.
- `cookedWeight` items (e.g. quinoa cozida, which has no raw entry) are bought by cooked weight with a hint in 042. A follow-up can add raw catalog entries.
- The DP size is bounded by `exactMax` + 25 000. A perf test keeps 2 000 demands under 50 ms.

## Decision record
ADR-086 in `docs/decisions.md`.
