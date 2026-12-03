---
id: 025a
slug: derived-targets
milestone: M2
critical: true         # nutrition math that drives recommendations (targets shown next to the plan, read by planner/compliance/025c)
deps: [020, 021a]      # 020 PlanRules model + tolerance helpers; 021 food model (types, validateNutrients, matchEquivalents) via 021a
blocked_on: ""
---

# 025a — Derived targets from prescribed portions

## Goal
The dietitian's plan often lists portions ("2 porções de cereais ao almoço") but no macros. Prato should still show per-slot and daily kcal/protein/carbs/fat/fibre for each day type, labelled `derived`, computed from the prescribed exchange portions and food composition (PRD "Targets without screenshots"). This item adds the pure computation to `packages/domain`. The output is a read-only view next to the plan's own targets. It never writes into `PlanRulesContent` (safety 2), it shows uncertainty as ranges (safety 5), and it never turns an unknown into 0. 025b (estimated targets), 025c (plan-fit check), 023 (review screen) and 030 (planner) consume it. There is no DB, API, MCP or UI here.

## Acceptance criteria
- [ ] AC1 Specific food. Given an equivalent of `g` grams mapped to a food with per-100 g value `v` for a macro, When `equivalentMacros(g, food)` runs, Then that macro is the point `{ lo, mid, hi } = g·v/100`. Energy uses the food's `energyKcal` as published by its single source (ADR-015), with no Atwater recomputation. Macro keys map `energyKcal→kcal`; `proteinG`, `carbsG` (available carbohydrate, excluding fibre), `fatG` and `fibreG` keep their names. A `null` food value gives `null` (unknown), never 0.
- [ ] AC2 Exchange portion. Given an `ExchangeGroup`, When `groupPortionProfile(group, foodsById)` runs, Then for each macro the value is computed over the equivalents that resolve to a food with a non-null value: `lo` = min, `hi` = max, `mid` = unweighted mean. `partial` is true when some equivalents are unresolved. With no resolved equivalent the macro is `null`. When all equivalents agree, `lo === mid === hi`. The bounds are per macro: the lowest-kcal food and the lowest-protein food may differ.
- [ ] AC3 Resolution. Equivalents resolve through their `foodId`, else through 021's `matchEquivalents` (exact normalised name or alias). Matching is read-only: the plan is never changed and no `foodId` is written back. An unknown `foodId` produces warning `unknownFoodId` and the equivalent counts as unresolved. `coverage` is `{ equivalents, resolved, unresolvedPaths }`, where paths look like `groups[2].equivalents[5]`.
- [ ] AC4 Slot totals. Given a slot, its derived macros are `Σ portions × profile` over its exchanges, applied to `lo`, `mid` and `hi` separately. `partial` is the OR of its parts. If any exchange with `portions > 0` has a `null` profile for a macro, the slot's macro is `null`. There is no partial lower bound, because an understated total could read as a deficit (safety 3). A slot with no exchanges has `null` macros and warning `slotWithoutExchanges` at `slots[i]`.
- [ ] AC5 Daily per day type. Given a day type, `days[dayType].daily` = Σ of the derived macros over `slotsFor(content, dayType)` (020).
  - A slot without exchanges is skipped and sets `partial: true` on the daily value.
  - A `null` slot macro makes the daily macro `null`.
  - If no slot lists `training`, `days.training` equals `days.rest` with `fallback: true`, mirroring 020's `dailyTargetsFor`. It is never an empty (0 kcal) day.
- [ ] AC6 Rounding. Sums use unrounded values. Rounding happens once, in `toDerivedTarget(value, key)`, which returns a 020 `Target` `{ min: round(lo), max: round(hi), source: 'derived', reviewStatus: 'pending', method: 'composition-v1' }`. `round` is half-up to `DERIVED_ROUNDING` (kcal 5, grams 1), with float noise removed. `mid` and `partial` stay on the derived value for display.
- [ ] AC7 Never overwrite. `deriveTargets` does not change its inputs (deep-frozen inputs never throw) and returns a separate `DerivedTargets`. `targetsSideBySide(content, derived, dayType)` returns per slot (by index) and per day, for each macro, `{ plan?: Target; derived?: Target; derivedPartial?: boolean }`. `plan` is the plan's stored target as-is (any `source`), using `dailyTargetsFor` for the daily value. `effectiveTarget(pair) = pair.plan ?? pair.derived`, so the plan's own value always wins. No function here returns a `PlanRulesContent`.
- [ ] AC8 Fail closed. `deriveTargets(content, foods)` re-runs `validatePlanRules(content)` and 021's `validateNutrients` on each referenced food. On any error it returns `{ ok: false, error: 'invalidPlan' | 'invalidFood', issues }`, with issue paths only. It never derives from unvalidated numbers (CLAUDE.md rule 2).
- [ ] AC9 Bounds warnings. When a rounded derived slot or daily target lies outside `PLAN_BOUNDS.slot`/`.daily`, or daily kcal is below `PLAN_BOUNDS.lowDailyKcal`, the result keeps the value unclamped and adds warning `derivedOutsideBounds` (path e.g. `days.rest.daily.kcal`, params `{ min, max }`). Warnings never block.
- [ ] AC10 Provenance. `sources` lists the distinct `{ source, version }` of the foods actually used, sorted, so consumers can show the attribution that ADR-015 requires ("Fonte: … v…").
- [ ] Privacy: everything is pure and computed from one person's plan. The output has no `personId`, no plan text (food names, notes, group names) and no catalog names, only slot kinds, indices, codes, paths, numbers and source ids/versions (P8). Derived targets are that person's health data (safety 10). Consumers (023, 025b, 025c, 035) compute them only from the session person's active plan through `scopedDb` and test that scoping. They never appear in the partner's view (safety 8).
- [ ] pt-PT copy / a11y: N/A, no UI. Recommended copy for the consumer item's i18n catalog: label "derivado", hint "calculado a partir das porções do plano · valor aproximado", partial "cálculo parcial: há alimentos sem dados", and a "Fonte: …" line.
- [ ] Token budget (if MCP): N/A, no MCP change. For 022/035: a brief digest of `days.*.daily` (2 day types × 5 macros as `min–max`) is ≤ 80 tokens. Per-slot values go only in `detail: "full"`.

## Design
- **Domain (pure)**, new folder `packages/domain/src/derived/`:
  - `types.ts`:
    - `DerivedValue { lo; mid; hi; partial }`.
    - `DerivedMacros = Readonly<Record<MacroKey, DerivedValue | null>>`, where `null` means unknown.
    - `DerivedSlot { slotIndex; kind; macros }`.
    - `DerivedDay { dayType; slots; daily; fallback }`.
    - `DerivedTargets { days: Record<DayType, DerivedDay>; coverage; sources; warnings: Issue<DerivedWarningCode>[] }`.
    - `DERIVED_WARNING_CODES = ['unknownFoodId', 'slotWithoutExchanges', 'derivedOutsideBounds'] as const` (ADR-017 pattern).
  - `compose.ts`: `equivalentMacros`, `groupPortionProfile`, `addValues`, `scaleValue`. Absorbing `null` is implemented once, in `addValues`.
  - `derive.ts`: `deriveTargets(content: PlanRulesContent, foods: readonly Food[]): Result<DerivedTargets, 'invalidPlan' | 'invalidFood'>`. It iterates in content order, so it is deterministic.
  - `round.ts`: `DERIVED_ROUNDING`, `roundTo(x, step)`, `toDerivedTarget`.
  - `view.ts`: `targetsSideBySide`, `effectiveTarget`.
  - `index.ts`, re-exported from `src/index.ts`.
  - Reuses `MacroKey`, `DayType`, `Target`, `PLAN_BOUNDS`, `slotsFor`, `dailyTargetsFor` and `validatePlanRules` (020), `Food`, `validateNutrients` and `matchEquivalents` (021), and `Issue`/`Result` (ADR-017). There is no new dependency.
- **Units**: the catalog is per 100 g of edible part, and ml-basis foods are already normalised by 021's `per100g` with their density. 020 `Equivalent.grams` is the edible weight in the state the matched entry describes (raw and cooked are separate catalog entries). Any ml→g conversion of a plan line belongs to import (022), so 025a works in grams only.
- **Computed on read, never stored**: the output is a pure function of (plan version, food table version), so there is no table, cache or migration. Callers may memoise by `(planVersionId, sources)`.
- **API / MCP / DB / UI**: none. Consumers: 023 (review screen), 025b (estimated next to derived), 025c, 030, and 022/035 digests.
- **Files**:
  - Source: `packages/domain/src/derived/{types,compose,derive,round,view,index}.ts`, `src/index.ts`.
  - Tests: `src/derived/{compose,round,view}.test.ts`, `src/derived/derive.property.test.ts`, `test/arbitraries/derived.ts` (a valid plan plus foods, built on the 020/021 arbitraries with a controllable resolved/unresolved mask), `test/fixtures/synthetic-plan-foods.ts` (hand-written, round numbers, invented foods).
  - Docs: `docs/domain-model.md` (derived targets are computed on read and never stored), `docs/decisions.md` (ADR below, next free number), `docs/backlog.md`, `docs/progress.md`.
  - Estimate: about 230 lines of source and 330 of tests.

## Test plan
- **Property tests** (fast-check, fixed seed, ≥ 200 runs each, synthetic data only):
  - P1 Order and finiteness: every non-null value has `0 ≤ lo ≤ mid ≤ hi`, all finite. `hi ≤ Σ portions × max grams in group × FOOD_BOUNDS max / 100`.
  - P2 Additivity (relative eps 1e-9):
    - daily = Σ slots for `lo`, `mid` and `hi`;
    - a slot = Σ portions × profile;
    - splitting an exchange `{g, a+b}` into `{g, a}` and `{g, b}` leaves totals unchanged;
    - merging two plans' slot lists gives the sum of their dailies.
  - P3 Monotonicity:
    - raising any `portions` never lowers `lo`, `mid` or `hi` of that slot or of any day containing it;
    - raising any equivalent's `grams` or any food's value never lowers the group's `lo`, `mid` or `hi`;
    - adding a resolved equivalent never raises `lo` and never lowers `hi`.
  - P4 Units and homogeneity:
    - a 100 g equivalent of food `f` at 1 portion gives exactly `f`'s per-100 g values;
    - scaling every `grams` by `k` scales every value by `k`;
    - permuting equivalents or `foods` leaves the result unchanged (within eps).
  - P5 Unknown is never 0:
    - unresolving every equivalent of a group used with `portions > 0` makes that macro `null` in each affected slot and day, never a number;
    - unresolving only some equivalents gives `partial: true` and a range inside the fully resolved range.
  - P6 Rounding:
    - `|roundTo(x, s) − x| ≤ s/2`;
    - `roundTo` is idempotent and order-preserving, so `min ≤ max` always holds;
    - outputs are multiples of the step.
  - P7 Never overwrite:
    - deep-frozen inputs never throw, and the inputs deep-equal their snapshots afterwards;
    - in `targetsSideBySide`, `plan` deep-equals the stored target and `effectiveTarget` returns it whenever it is present;
    - every derived `Target` has `source: 'derived'` and `reviewStatus: 'pending'`;
    - two runs give deep-equal results.
  - P8 No leak: every plan and catalog string gets a `"§"` prefix, and `JSON.stringify` of results, warnings and errors never contains `"§"`.
  - P9 Fail closed: injecting one fault into the plan (from 020's fault catalog) or one into a food (from 021's) gives `ok: false` with that path. No derived numbers are returned.
- **Example tests** (synthetic fixture): a group whose equivalents differ (range, mean `mid`); a single-equivalent group (point); a training-day fallback; a notes-only slot (`slotWithoutExchanges`, daily `partial`); `derivedOutsideBounds` at exactly 1200 and 1199 kcal; rounding at 2.5 g and 12.5 kcal (half-up); `unknownFoodId`; `sources` with two table versions.
- **Contract tests / E2E**: none (no API, MCP or UI). Domain coverage stays ≥ 90 % (target 100 % for `derived/`).

## Out of scope
- Estimated targets from measurements (025b) and the plan-fit comparison and summary (025c).
- Optional nutrients (sugars, salt, saturates). Recipe-level nutrition (026).
- A weighted central value from what the household actually eats (051). Edible-portion or yield factors.
- Any UI, persistence, MCP output or i18n keys (each consumer adds its own).

## Risks / notes
- **Critical**: reviewers check that no path yields 0 for an unknown, that nothing writes to `PlanRulesContent` or sets `confirmedByDietitian`, and that derivation fails closed on invalid inputs.
- `carbsG` here is available carbohydrate (INSA/Ciqual). If a dietitian's carbs target uses total carbohydrate, the side-by-side view may differ by the fibre amount. 023 shows both values and never reconciles them.
- Ranges are per-macro bounds over equivalents, not one joint food choice. Exchange lists are designed so equivalents match on the group's key macro, so wide ranges on other macros are expected and are shown honestly.
- The values are only as good as catalog coverage (021 AC9 ≥ 95 % on the fixture). Unresolved foods are fixed with an alias PR or in the 023 editor, never by fuzzy matching.
- Size: if the diff exceeds ~600 lines, move `view.ts` and its tests into 025b, which needs a three-way view anyway.

## Proposed ADR (implementer adds it at the next free number)
**ADR-0XX: Derived targets — ranges over equivalents, unknown never 0, computed on read.**
- **Decision**:
  - One exchange portion is summarised per macro as min/mean/max over the equivalents that resolve to a food. When a specific food is chosen (planner, logging), its exact values are used instead.
  - Totals add `lo`, `mid` and `hi` separately.
  - An unresolved prescribed portion makes that macro unknown (`null`) for the slot and the day. There is no partial lower bound, because an understated total could read as a deficit. A slot with no exchanges is skipped and marked `partial`.
  - Training days with no training slots fall back to rest.
  - Sums are unrounded. Rounding is half-up, once, at the output (kcal 5, g 1).
  - Derived targets are a separate read model next to the plan's own targets. The plan's value wins (`plan ?? derived`). They are never stored and never edit PlanRules. `reviewStatus` is always `pending`.
  - Energy is the source's `energyKcal`, and each food comes from a single source (ADR-015).
- **Why**: safety 2 (the plan is the authority), 3 (no implied deficits) and 5 (show uncertainty), plus CLAUDE.md rules 1 and 2.
- **Alternatives**:
  - Mean only, with no range (rejected: hides the uncertainty).
  - A "typical" food per group (rejected: arbitrary, and the plan does not name one).
  - Partial sums as lower bounds (rejected: they can understate energy).
  - Persisting derived targets in the plan (rejected: they go stale when the food table changes, and safety 2 rules it out).
  - Outward rounding (rejected: it adds noise such as "12–13 g" for a point value).

## Owner decisions (2026-11-30, issue #35)
- **Q1–Q4:** defaults. Derived targets are computed on read.
- **Owner note:** if computing on read ever becomes a performance or cost problem, storing derived targets is acceptable. They must be recomputed only when a new plan version is activated (or when the food catalog version changes) and keyed by plan version, so they can never drift from the active plan.
