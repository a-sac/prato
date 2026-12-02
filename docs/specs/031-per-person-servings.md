---
id: 031
slug: per-person-servings
milestone: M3
critical: true         # nutrition math that drives recommendations (components fill exchange gaps) and the privacy boundary between household members (portion/mealName vs diet facets)
deps: [030, 012b]      # 012b for visibleFacets/FacetMap (not in 030's chain); 020/026/029 come through 030
blocked_on: ""
---

# 031 — Per-person servings, personal components and private compliance

## Goal
Shared meals are one dish with different portions (ADR-020: portions differ per person). This item turns each `PlannedMeal` into one serving per eater:
- a scale of the recipe;
- for a person with a plan, personal components (e.g. "+ 60 g arroz" only for them) that close the gaps 030 reports, using foods from that person's own plan equivalents.

A person without a plan gets a simple portion preference and never has diet data computed (ADR-018). Compliance is per person: visible to the other member only if the subject shares that category (ADR-033); private by default. Cooking quantities are the sum of servings: raw for 040's grocery aggregation, rounded for cook mode. Pure domain (CLAUDE.md rule 1); no DB, API, MCP or UI.

**Assumptions** (from `docs/specs/030-domain-planner.md`; adapt names, keep behaviour):
- A1, 030 output:
  - `PlannedMeal { key; date; meal; kind: 'shared' | 'individual' | 'lunchbox'; eaters; cook; minutes; recipeId: string | null; leftoverOf; cooksFor; why }`.
  - The private `Serving { key; scale; gaps; fit: 'within' | 'gaps' | 'noSlot' | 'unverified'; why }`, one per (cell, eater with rules), in `WeekPlanDraft.personal[memberId].servings`.
  - 030 chooses `scale` from `PORTION_SCALE` with `fitRecipe` (no bucket above `band.hi`). `gaps[bucket] = band.lo − s·r`.
  - 031 never re-chooses the scale. It only adds components.
- A2, 026 shape, as adopted by 030's `PlannerRecipe`: `servings` ≥ 1 and `ingredients { foodId?; grams? }[]`, with edible grams per recipe yield. For display and cook totals, 031 also reads 026's `{ key; qty: number | null; unit: 'g' | 'ml' | 'unit' }` per ingredient. `qty: null` means "q.b." (to taste) and is never scaled.
- A3, 030 and 020 helpers are reused, not redefined:
  - from 030: `PORTION_SCALE`, `planBuckets`, `slotNeeds`, `recipePortions` (with its category fallback and `unverifiedGrams`);
  - from 020: `exchangeBand`, `effectiveTolerance`, `DayType`.

## Acceptance criteria
- [ ] AC1 Eater profiles. `EaterProfile` is one of two shapes:
  - `{ kind: 'plan'; memberId; rules: PlanRulesContent; dayType; avoid: readonly FoodId[]; serving: Serving }`, where `serving` is 030's.
  - `{ kind: 'noPlan'; memberId; pref: { scale } }`, where `pref.scale ∈ PORTION_SCALE ∩ [0.5, 2]` and `DEFAULT_PORTION_PREF = { scale: 1 }`.
  - `validateEaterProfile` returns `outOfBounds`/`badStep`/`notFinite` issues, or `keyMismatch` when `serving.key ≠ meal.key` (ADR-017: code, path and numeric params only).
  - `dayType` is `'rest'` until 039.
- [ ] AC2 Portions. For a `plan` eater, 031 computes `r = recipePortions(recipe, rules, buckets, categoryOfFood)` and `needs = slotNeeds(rules, buckets, dayType, meal)` with 030's functions. It has no exchange maths of its own.
- [ ] AC3 Scale. A `plan` eater gets `s = serving.scale` (030). A `noPlan` eater gets `s = pref.scale`, no components, no portions and `private: null`.
- [ ] AC4 Personal components. For each bucket `b` with `serving.gaps[b] > 0`, at most `MAX_COMPONENTS = 3` (largest gap first, ties in bucket order):
  - **Food**: the first usable equivalent among the bucket's groups in plan order. Usable means it has a `foodId` that is not in `avoid`. An equivalent whose `foodId` is already a recipe ingredient is preferred ("um pouco mais de frango").
  - **Amount**: `c = needs[b].need − s·r[b]` portions. The grams are `kitchenRound(c · equivalent.grams)`. If those rounded grams leave the bucket below `band.lo`, the next kitchen step up is used.
  - **Bound**: the served amount `s·r[b] + c` is ≥ `band.lo`, never below the plan's minimum (safety 3). It is ≤ `band.hi` plus one kitchen step.
  - **No usable equivalent**: no component is added, and compliance reports `below`.
  - Components never remove or replace recipe ingredients, and they are added only to buckets that have a gap.
- [ ] AC5 Kitchen rounding. `kitchenRound(q, unit)`:
  - **g and ml**: steps are 1 below 50, 5 below 250, 10 below 1000 and 25 above that. Rounding is half up, and a positive amount never becomes 0. Error: `|r − q| ≤ max(1, 0.05·q)`.
  - **unit**: per-person display rounds to the nearest 0.5 (minimum 0.5). Cook totals round up, so `q ≤ r < q + 1`.
- [ ] AC6 Cook quantities. `cookQuantities(recipe, servings)` returns ingredient lines and component lines:
  - Ingredient lines are `{ key, foodId?, unit, raw, qty }`, where `raw = Σ_p s_p · ingredient.qty / recipe.servings` and `qty = kitchenRound(raw)`. "q.b." lines pass through with `qty: null`.
  - Component lines are grouped by `(foodId, unit)` and have the same `raw`/`qty` pair.
  - `groceryLines(...)` returns raw amounts with no `memberId`, so 040 aggregates before rounding to packs.
- [ ] AC7 Meal servings. `servingsForMeal(meal, recipe, profiles, categoryOfFood)` returns `[]` when `recipeId` is `null`. Otherwise it returns one `{ household: HouseholdServing; private: PrivateServing | null }` per eater, in `meal.eaters` order. A missing profile is a `missingProfile` error.
  - `HouseholdServing = { mealKey; memberId; scale; components: { foodId; qty; unit }[] }`.
  - `PrivateServing = { memberId; dayType; portions; componentBuckets; compliance; complianceBuckets }` (`compliance` is the status only, under `goals`; `complianceBuckets` carries need/served, under `plan`), built for `plan` eaters only.
  - `meal` is never changed (recipe, eaters, kind), so 039's re-flow of shared meals changes only portions (ADR-022). 039 passes a new 030 `Serving`, and the components are recomputed.
- [ ] AC8 Compliance (private). `mealCompliance(needs, served)` uses the per-bucket `served = s·r + components`, after rounding. It returns `{ status: 'within' | 'outside' | 'noSlot' | 'unverified'; buckets: { bucket; need; served; status: 'below' | 'within' | 'above' }[] }`, where `unverified` carries over from 030's `fit`.
  - `dayCompliance(meals, freeMeals)` returns counts only: `{ within, outside, freeMeal, notApplicable }`.
  - A meal in `ResolvedWeek.own.freeMeals` counts as `freeMeal` and is never scored.
  - The codes are neutral (safety 6).
- [ ] Privacy:
  - `HouseholdServing` has no diet fields at type level. `servingFacetMap(kind): FacetMap<HouseholdServing>` maps `mealKey` and `memberId` to `'household'`. It maps `scale` and `components` to `'portion'` for `shared` meals and to `'mealName'` for `individual`/`lunchbox` meals (012b facet meanings).
  - Consumers project with 012b's `projectForViewer`/`visibleFacets`.
  - `PrivateServing` (portions, buckets, `dayType`, compliance) is diet data. It is never stored in household rows and is visible to the other member only if the subject shares that category (ADR-033); private by default, through 012b's projection and its per-category facets.
  - Each eater's result depends only on that eater's profile and the recipe.
  - Private modes (`sick`, `freeMeal`) are not inputs to any `HouseholdServing` (ADR-016).
- [ ] pt-PT copy / a11y: N/A. The domain emits codes, and 033/034 map them: `within` "dentro do plano", `below` "abaixo do plano", `above` "acima do plano", `freeMeal` "refeição livre", and the units "g", "ml", "un.".
- [ ] Token budget: N/A (no MCP change). 035's brief digest quotes only `scale` and the number of components per eater.

## Design
- **Domain (pure)**, new folder `packages/domain/src/servings/`:
  - `types.ts`: `EaterProfile`, `PortionPref`, `HouseholdServing`, `PrivateServing`, `MealCompliance`, `ServingIssueCode` (const tuple).
  - `bounds.ts`: `SERVING_BOUNDS` (pref 0.5–2 on the `PORTION_SCALE` grid; `MAX_COMPONENTS = 3`; eaters ≤ 12) and `DEFAULT_PORTION_PREF`.
  - `components.ts`: `fillGaps` (AC4).
  - `round.ts`: `kitchenRound`.
  - `cook.ts`: `cookQuantities`, `groceryLines` (AC6).
  - `compliance.ts`: `mealCompliance`, `dayCompliance` (AC8).
  - `serve.ts`: `servingsForMeal` (AC7).
  - `facets.ts`: `servingFacetMap`.
  - `index.ts`, re-exported from `src/index.ts`.
  - It reuses `Result`/`Issue` (ADR-017), 030's planner helpers, 020's tolerance and 012b's `FacetMap`. There is no new dependency.
- **Server contract for later items** (no code here):
  - `meal_serving` is household-scoped and stores only `HouseholdServing`. Both members read it to cook and shop; hiding it is a projection concern (012 risk note).
  - Compliance is computed on read in the subject's own scope (`sdb.own`) and never stored.
  - When B generates the week, A's household part is computed by a fixed server capability, `sdb.memberServing(memberId, meal, recipe)`, inside 030's trusted constraint read. It returns only `HouseholdServing`. 033/035 implement it and add a contract test.
  - The `categoryOfFood` map passed to `servingsForMeal`/`fillGaps` must be the global 021 food catalog, never derived from a member's plan (a plan-derived map would let free-text plan ids reach `HouseholdServing` again). 033/035 add a contract test with a non-catalog plan `foodId` that must not appear in the household serving. Downstream UI/MCP (033/034/040) must not surface the `source: 'component'` tag of cook/grocery lines beyond what cook mode needs.
- **API / MCP / DB / UI**: none.
- **Files**:
  - Source: `packages/domain/src/servings/*.ts` and `src/index.ts`.
  - Tests: `src/servings/{components,round,cook,compliance,privacy}.property.test.ts`, `src/servings/examples.test.ts`, `test/arbitraries/servings.ts` (reuses `test/arbitraries/planner.ts`).
  - Docs: `docs/domain-model.md` (MealServing household/private split), `docs/decisions.md` (ADR), `docs/backlog.md`, `docs/progress.md`.
  - Estimate: about 260 lines of source and 300 of tests. If the diff exceeds ~650 lines, move `compliance.ts` and its tests into 031a.

## Test plan
- **Property tests** (fast-check, seeded, ≥ 200 runs; plans and recipes from 030's arbitraries, `Serving` from `fitRecipe`):
  - S1 monotone:
    - Each per-person ingredient amount is non-decreasing in `s`.
    - Component grams are non-decreasing in the gap (same bucket and equivalent).
    - Cook totals are non-decreasing in each `s_p` and when an eater is added.
    - A `noPlan` scale equals `pref.scale`.
  - S2 floor (safety 3): every bucket with a gap and a usable equivalent ends with `served ≥ band.lo` and `served ≤ band.hi + one kitchen step`. Buckets without a gap get no component.
  - S3 bounds: at most 3 components; no food from `avoid`; recipe ingredients are always kept; the scale is unchanged from 030.
  - S4 totals = sum: each line's `raw` equals Σ of the per-eater raws within 1e-9, and total servings = Σ `s_p`.
  - S5 rounding: the AC5 error bounds hold, `q > 0 ⇒ r > 0`, and `kitchenRound` is idempotent.
  - S6 no diet for a person without a plan: a `noPlan` eater has `private === null` and empty `components`, and `recipePortions`/`slotNeeds` are never called for it (spy in a test-only wrapper).
  - S7 independence: changing A's profile (rules, `dayType`, `avoid`, `serving`, `pref`) leaves B's `{ household, private }` deep-equal.
  - S8 private-mode invariance: varying `freeMeals` changes only `dayCompliance`. `HouseholdServing` has no such input.
  - S9 leak markers: plan strings (group ids, names, equivalent `food`, notes) are given a `"§"` prefix. No household part contains `"§"`, a bucket id or `dayType`, and its keys are exactly the `servingFacetMap` keys.
  - S10 projection: with `visibleFacets(B, A, { portions: false, personalMeals: true })`, a shared serving projects to `{ mealKey, memberId }` and an individual one keeps `scale` and `components`; the reverse holds when the switches are swapped. Diet facets are visible to the other member only if the subject shares that category (ADR-033); private by default (012b).
  - S11 purity: frozen inputs never throw, repeated runs are deep-equal, and `meal` is unchanged.
- **Example tests** (synthetic only):
  - A shared rice-and-chicken dinner where one plan eater has a carbs gap gets a rice component, while the eater without a plan has `scale = 0.75`.
  - Fit cases: `noSlot` (a plan without supper), `unverified` carried over, and a gap with only avoided equivalents giving `below`.
  - A free meal counts as `freeMeal`.
  - `kitchenRound` around 49.6, 50, 249.5 and 1000, and the unit ceiling.
- **Contract / E2E**: none (no API/UI). Domain coverage ≥ 90% (target 100% for `servings/`).

## Out of scope
- Choosing the scale (030 `fitRecipe`).
- Persisting `person.portion_scale` and the "Porção habitual" control (proposed 031b).
- `meal_serving` persistence and `sdb.memberServing` (033/035).
- Macro/kcal compliance (025a).
- Weekly count rules (030/030a).
- Personal slots such as breakfast and snacks (030b).
- Guests (036), leftovers and batch cooking (032), manual overrides and "Ajustar" (037).
- The "Refeição livre" toggle (034, profiles with a plan only).
- Two-profile joint optimisation (v2).

## Risks / notes
- **Critical**: reviewers check that no `diet` value (buckets, portions, `dayType`, reasons) reaches `HouseholdServing`, that no-plan eaters never touch diet code paths, and that no bucket with a usable equivalent ends below `band.lo`.
- **Inference**: a visible scale can reflect training days. `share_portions = false` hides the per-person breakdown, but not the household cook totals, which allow subtraction. This follows ADR-020 and 012b; 012c copy may mention it.
- **Scale monotonicity is 030's concern**: 030's score is a mean relative error minus a gap-count penalty, and it is not proven monotone in needs. 031 tests monotonicity of the quantities given a scale (S1).
- Fixtures are synthetic. Never read `data/`.

## Proposed ADR
**ADR-0xx: Per-person servings — 030 scale + gap components, preference for no-plan, household/private split.**
- **Decision**:
  - The scale of a person with a plan comes from 030's `fitRecipe` on the shared `PORTION_SCALE` grid.
  - 031 fills each bucket gap with at most 3 personal components from that person's own plan equivalents, preferring more of a food already in the dish. Amounts aim at the need, are rounded to kitchen steps and never end below `band.lo`.
  - A person without a plan uses a portion preference (0.5–2 on the same grid, default 1), and no diet data is computed for them.
  - Output splits into a household-scoped `HouseholdServing` (scale and components; facet `portion` on shared meals and `mealName` on individual meals and lunch boxes) and a `PrivateServing` (diet data, visible to the other member only if the subject shares that category (ADR-033); private by default per 012b; computed on read, never stored).
  - A fixed server capability computes another member's household part without exposing their plan.
  - Cook totals are the raw sum of servings. Rounding happens last: per meal for cook mode, per pack in 040.
  - Free meals affect only private compliance counts.
  - The "Refeição livre" control moves from 029's note to 034.
- **Why**: one scale grid and one portion maths (030) avoid parallel abstractions. Filling gaps from the dietitian's own equivalents keeps the shared dish unchanged (ADR-022) and respects plan minimums (safety 3). The split makes the 012b contract structural.
- **Alternatives**:
  - 031 re-choosing the scale (rejected: it would duplicate 030 and could disagree with `checkWeek`).
  - Storing compliance (rejected: it goes stale when a plan is activated).
  - Leaving A's serving provisional until A opens the app (rejected: the list and cook totals would be wrong).

## Owner decisions (2026-11-30, issue #35, ADR-036)
- **Q1–Q4:** defaults.
- **Cooking by feel.** The owner cooks by eye and won't weigh or size portions precisely every day. Portions are therefore **rough guidance**, not a measurement task:
  - Show portions in **household terms first** (e.g. "um prato normal", "meio prato", "1 concha", "2 colheres de sopa", "do tamanho da palma da mão"), with grams secondary or on tap. Use coarse kitchen steps; never show false precision such as "137 g".
  - Cook mode (034) shows the total to cook in the same rough terms ("um pouco mais do que o costume").
  - Logging (050) defaults to "comi mais ou menos o planeado", one tap, with no quantities required. Adjusting is optional and coarse: menos / igual / mais.
  - Compliance and plan-fit (025c) treat portions as approximate. Small deviations never count against the person, and the shown uncertainty reflects that portions were estimated.
