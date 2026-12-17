---
id: 032
slug: batch-leftovers
milestone: M3
critical: true         # 032a: changes generateWeek/checkWeek, the hard-constraint oracle (allergy, excluded foods, plan fit, tag max and smallOk caps now count reheated cells; ADR-042). 032c: puts a new per-person column into the trusted cross-member `sdb.weekPlanning` read, snapshots it in person rows and adds a per-viewer projection of `cooksFor` (privacy boundary). 032e: cross-week references in stored docs and in 040b's "bought once" rule. 032f/032g: extras change plan-fit maths (safety 3) and the stored week shape. 032b (own-row add-only column, as 031b/ADR-082) and 032d (labels) are not critical
deps: [030]            # parts also need 031b, 033b/033d, 033c, 040b (see the split)
blocked_on: ""
---

# 032 — Batch cooking, leftovers, lunch boxes and busy days

About 3,700 changed lines in total, so the item is split in seven parts. Build order: **032b** (not critical, can start now) → **032a** → **032c** → **032d** → **032e** → **032f** → **032g**.

| part | what | deps | critical | ~lines |
|---|---|---|---|---|
| 032a | Domain: leftover groups by rhythm, lunch boxes, busy days, freezer, `checkWeek` rules, `cooksForOf`, `leftoverInfo` | 030a | yes | 600 |
| 032b | "Como sobras reaquecidas": `person.eats_leftovers`, `/api/me/leftovers`, Eu switch | 031b | no | 520 |
| 032c | Weeks wiring: constraints, person-row snapshot, loader checks, `cooksFor` projection, swap of sources and leftovers | 032a, 032b, 033b, 033d | yes | 550 |
| 032d | Semana labels: "Sobras do jantar de domingo", "Fazer a mais", "Do congelador" | 032c, 033c | no | 250 |
| 032e | Across weeks: a Sunday batch covers next Monday to Wednesday, and it is bought once | 032c, 040b | yes | 550 |
| 032f | Domain: multi-day extras (soup as a starter, homemade dessert), batch servings down to zero, fit with extras | 032a | yes | 600 |
| 032g | Extras wiring: Rotina switches, servings, demand, loader/view, Semana rows | 032f, 032e, 029d | yes | 650 |

## Goal
The household cooks once and eats twice, packs the previous dinner into tomorrow's lunch box, cooks in batches on chosen days and leans on leftovers on busy days (ADR-035, ADR-044, 029d's rhythm). Today `generateWeek` cooks every cell fresh, leaves no-time cells empty and fills lunch boxes with ≤ 20-minute dishes. This item plans reheated meals from earlier cooks, with zero Claude usage. Leftovers go only to people who accept them, stay within fridge days (or the freezer), and every eaten serving is still bought once (ADR-086). PRD §0 "Effort" and "Real life".

## Acceptance criteria
- [ ] AC1 Candidates (032a, `leftoverPlan(cells, rhythm, accepts)`, pure, reads no private diet data). A cell can be planned as leftovers only when **every** eater accepts leftovers and at least one holds: (a) it is a lunch box; (b) it has `minutes ≤ QUICK_MAX_MINUTES` (busy or short, including 0); (c) the rhythm is `cookOnceEatTwice` and the cell is a lunch; (d) the rhythm is `everyFewDays` and the date is not a cook day (the first planned date and every second date after it); (e) the rhythm is `batch` and the weekday is not in `batchDays`. Sources are the other home cells (shared/individual) with `minutes > 0` that are not `fixed`. A lunch box is never a source.
- [ ] AC2 Assignment (032a). Candidates are taken in chronological order. Each takes an earlier source `s` with `eaters(c) ⊆ eaters(s)`, an age `daysBetween(s, c) ≤ fridgeDays` (or `≤ FROZEN_MAX_DAYS` = 7 when `rhythm.useFreezer`, and then the group requires the tag `freezes`) and fewer than `PLANNER_QUOTAS.maxLeftovers` (6) dependents. Ties go to the fewest dependents, then the latest source, then the key. A candidate with no source stays fresh, and with `minutes = 0` it stays `noCookTime`. Given Mon dinner shared (A, B) and a Tue lunch box for A, When generated, Then Mon dinner `cooksFor` = [Mon dinner, Tue lunch box A], and the lunch box has `leftoverOf` = Mon dinner, the same `recipeId`, `why` including `leftover`, and a `packable` recipe.
- [ ] AC3 Generation (032a, `generateWeek`). A group (source plus leftovers) is one unit.
  - **Options**: recipes eligible for the source (as today) and, ignoring minutes and equipment (reheated, as `checkWeek` already judges), on every leftover cell; plus `freezes` when AC2 needs it. A group with no option drops its latest leftover, which becomes a singleton, until options exist.
  - **Search**: tag `max` rules and the weekly `smallOk` cap count every cell of the unit and are never relaxed. Variety counts one fresh cook, and the one-protein-per-day rule checks every date the unit covers. With no pick after the full ladder, the source is retried alone and its leftover cells are queued as singletons.
  - **Output**: leftovers have `cooksFor: []` and `why` = relaxation codes, then `leftover`. The source's `cooksFor` is `[key, …leftover keys]` in chronological order. Leftovers count as their source recipe for the known ratio (030), and personal `Serving`s are per cell (that cell's slot). With no candidate cell (e.g. nobody accepts), the output is byte-identical to 030a's (golden fixtures).
- [ ] AC4 Check (032a, `checkWeek`, the oracle). `badLeftover` is also raised for `eaters ⊄ root.eaters`; for an age over `fridgeDays`, unless `useFreezer`, the recipe has `freezes` and the age is ≤ 7; and for a root's 7th or later dependent. A new personal code `noLeftovers` covers an eater with `acceptsLeftovers === false` on a leftover cell; on a shared cell `notForEveryone` is raised too (ADR-042 audience split). Tag `max` and `smallOk` counts include leftover cells. `checkWeek(generateWeek(i))` stays empty.
- [ ] AC5 Helpers (032a). `cooksForOf(meals)` derives every `cooksFor` from `leftoverOf`: a fresh or unfilled cell gets `[key, …cells whose chain root is it]`, a leftover gets `[]`. `leftoverInfo(meal, meals, rhythm, freezes)` returns `{ root: { key, date, meal }, state } | null`, for 032d and 053, where `state` (`leftoverState`) is `fridge` when age ≤ fridgeDays, `frozen` when past them with `rhythm.useFreezer`, a `freezes` dish and age ≤ 7, and `expired` otherwise (never valid; `checkWeek` refuses it as `badLeftover`).
- [ ] AC6 Preference (032b). Given the migration, `person.eats_leftovers boolean NOT NULL DEFAULT true` exists and existing rows read `true`. `GET /api/me/leftovers` returns `200 { leftovers: { eatsLeftovers } }` with `no-store`. `PATCH /api/me/leftovers` accepts exactly `{ eatsLeftovers: boolean }` and returns the same shape; anything else is 400 `INVALID_LEFTOVERS` and writes nothing. Neither route takes a person or household id; unauthenticated, household-less and foreign-origin calls get the same answers as `/api/me/portion`. Domain: `parseLeftoverPref`, and `toLeftoverPref(raw)` (a non-boolean reads as `true`).
- [ ] AC7 Eu switch (032b). An Eu section "Sobras", after "Porção habitual", holds a native `SwitchField` "Como sobras reaquecidas" with a hint and a note. Save-on-change, hold-and-re-read on failure, offline and load-error states are exactly 031b AC6–AC7 (`SharingSection` pattern).
- [ ] AC8 Weeks wiring (032c).
  - **Generation and snapshot**: generate sets `Eater.acceptsLeftovers` from every member's `toLeftoverPref(eats_leftovers)`, server-only through `weekPlanning.constraints` and never serialised, and stores each member's value in their own `PersonWeekDoc.eatsLeftovers`. Edit gates (033d swap, 035 patch) build eaters from that snapshot (absent = `true`), so a later change in Eu applies to newly generated weeks and never blocks edits to the current one.
  - **Swap**: on a source, options are recipes valid for the whole group, and the leftovers follow. On a leftover, options are fresh recipes for that cell, offered only when `minutes > 0` or it is a lunch box, and the write sets `leftoverOf: null`.
  - The server recomputes `cooksFor` with `cooksForOf` after every write and never trusts a stored or sent value.
- [ ] AC9 Labels (032d). Semana shows a "Sobras" badge (icon and text, DR-15) and "Sobras do jantar de domingo" on a leftover row, "Do congelador" on a frozen one, and "Fazer a mais: dá para mais {n} refeições." on a source (`n` = the length of the viewer's projected `cooksFor` − 1). The swap sheet shows the Copy notes.
- [ ] AC10 Across weeks (032e). Given batch day Sunday and fridge days 3, When week W is generated, Then Sunday's sources may cover next week's candidate cells for Monday to Wednesday (`PlannerInput.ahead` holds the resolved days; `WeekPlanDraft.ahead` the leftover meals and their servings), and W's list buys them because their root is in W. When W+1 is generated, each W `ahead` meal whose key is still a W+1 cell becomes a fixed leftover resolved through `PlannerInput.carryIn`, and 040b counts it as already bought. An unmatched one is dropped (it becomes a leftover for 045/050). W+1 stores its `carryIn`, and `drift` is true when W's current `ahead` differs from it.
- [ ] AC11 Extras (032f/032g). With the Rotina switches "Fazer sopa para vários dias" / "Fazer sobremesa caseira para vários dias" on (off by default), the planner adds at most one `soup` starter and one `dessert` extra per home cell, from known recipes tagged `soup` or the new tag `dessert`.
  - **Batch**: one cook of the recipe's `servings`, served down to zero in Σ eater scale (1 for a plan eater, the usual portion otherwise), within AC2's fridge or freezer age. No new batch of the same role starts while one lasts. The list buys each batch once.
  - **Plan fit**: for an eater with a plan, the fit uses main × scale + extras × 1 against the slot band. An extra is added to a cell only if a scale still fits for every such eater (safety 3); otherwise that cell gets no extra of that role. 031 fills gaps after the extras.
- [ ] Privacy:
  - `leftoverPlan` reads no rules, sensitivities, blocked or excluded foods (property). A leftover never crosses to someone who did not eat its root (`eaters ⊆`), so a hidden individual dish is never revealed through a lunch box.
  - **032c** `weekViewFor` drops from a shared cell's `cooksFor` any key of another member's single-eater cell whose `mealName` facet is hidden from the viewer. Twin run: with A's meal names off, B's bytes are unchanged by A's lunch-box recipe.
  - The preference is read or written only on the own row. It is not in `members()`, `peer`, MCP or any response except `/api/me/leftovers`, and appears in no `why` or shared code other than `notForEveryone` on shared cells. Cook totals of a source include the other member's leftover servings (ADR-036 residual: the cook must know how much to make).
- [ ] pt-PT copy / a11y: every string below is in `pt-PT.ts`. 44 px targets, 360 px, axe clean in light and dark, status messages in `role="status"` (DR-21), never colour alone (DR-15), Design rules checklist.
- [ ] Token budget (claimed by 032e, carried from 032d): no tool or schema change. `server/mcp/__tests__/token-budget.test.ts` samples the brief responses that read a planned week (`context`, and `prices` `estimate` over 040b's list) in a household whose weeks hold leftovers, meals ahead and carried leftovers. Each sample is ≤ 800 tokens, and none carries `cooksFor`, `leftoverOf`, `carryIn` or `ahead`. No week digest exists before 035c (`context.week` is `null`), so 035c adds its `plan` brief for the same sample week. 035's brief digest carries the `leftover` why, and `cooksFor` is not in it.

## Design
- **032a** `packages/domain/src/planner/` (critical; no IO, no new dependency):
  - `types.ts`: `Eater.acceptsLeftovers?: boolean` (absent = `true`, the DB default); `PERSONAL_VIOLATION_CODES` += `noLeftovers`; a doc comment on `cooksFor`. `bounds.ts`: `PLANNER_QUOTAS.maxLeftovers = 6`, `FROZEN_MAX_DAYS = 7`. `recipes/types.ts`: `FREEZES_TAG = 'freezes'`. `validate.ts`: `acceptsLeftovers` must be a boolean when present (`badShape`).
  - New `leftovers.ts`: `leftoverPlan` (AC1/AC2), `cooksForOf`, `leftoverInfo`. `generate.ts`: units instead of cells (AC3); `hardOk`, `varietyOk` and `relaxFlags` take a unit. `check.ts`: AC4. `eligible.ts`: `eligible(…, { reheat: true })` skips minutes and equipment. Exports go through `planner/index.ts` and `src/index.ts`.
- **032b** (not critical; the 031b/ADR-082 pattern): `planner/leftover-pref.ts` (`parseLeftoverPref`, `toLeftoverPref`). DB: `eatsLeftovers: boolean('eats_leftovers').notNull().default(true)` via `pnpm db:generate --name eats_leftovers` (one `ADD COLUMN`, numbered after the latest on `develop`). Server: `sdb.leftoverPref()`/`setLeftoverPref()` on the own row (re-validated before SQL, not on `McpScopedDb`); `routes/me.ts` `GET`/`PATCH /leftovers`. Client: `src/me/leftovers.ts` (strict parser, `['me','leftovers']`, `RouterContext.leftovers`, `fake-leftovers.ts`), `src/me/LeftoversSection.tsx`, `screens/Eu.tsx`.
- **032c** (critical; additive changes to 033a/b/d):
  - `server/db/weeks.ts` `constraints` reads `eats_leftovers` for `sdb.members()` ids only, into a branded server-only value; the service sets `Eater.acceptsLeftovers` at generation and reads `PersonWeekDoc.eatsLeftovers` for gates.
  - 033a: `loadPersonWeekDoc` takes an optional boolean `eatsLeftovers`; `loadWeekDoc` requires `cooksFor` to deep-equal `cooksForOf(meals)` (`badKey`), and stored pre-032 docs (all `[key]`, no leftovers) still load. `view.ts` gets the per-viewer `cooksFor` filter (Privacy).
  - 033d: `swapOptions` works on groups (AC8), still with at most 24 `checkAll` calls; `PATCH` recomputes `leftoverOf`/`cooksFor`, with an unchanged body.
  - **Note for 034a**: `cookLines` of a source sums the household servings of every key in its stored `cooksFor`; a leftover meal shows no cook lines.
- **032d** (not critical): `src/week/leftover-label.ts` maps `leftoverInfo` to catalog keys; `DayCard` shows the badge and lines; the swap sheet shows the notes. 034c reuses the map for Hoje (backlog note).
- **032e** (critical):
  - Domain: `PlannerInput.ahead?: { days: DayContext[] }` (≤ 7 resolved days after the week, never `own`) and `carryIn?: { key, date, meal, eaters, recipeId }[]` (W−1 roots dated in the 7 days before `start`); `WeekPlanDraft.ahead: PlannedMeal[]` (leftovers only); `rootCook` resolves keys through `carryIn`.
  - 033a: optional `WeekDoc.ahead?` (keys dated start+7…start+13, `leftoverOf` in the week) and `WeekDoc.carryIn?` (snapshot), absent = `[]`; servings may key `ahead` meals.
  - 040b (additive): `weekDemand` input `carryIn?` (root dates), so a W+1 leftover whose root is in W is never bought again. The server passes `[...meals, ...ahead]`.
- **032f/032g** (critical):
  - `RECIPE_TAGS` += `dessert` (label "Sobremesa"); the role is derived (`soup` → starter, `dessert` → dessert). `PlannedMeal.extras?: { role: 'starter' | 'dessert'; recipeId; leftoverOf: string | null }[]` (absent = none, ≤ 1 per role).
  - `fitWithExtras(main, extras, needs)` reuses `recipePortions`/`fitRecipe`. `checkWeek` judges extras like meals (eligibility per eater, age, `eaters ⊆`). `extraBatches(meals)` gives the servings left per batch.
  - 032g: household context optional `extras: { starter: boolean; dessert: boolean }` (absent = off) with a `setExtras` op (029a), shown in a Rotina section "Sopa e sobremesa" after "Ritmo de cozinha". 031 serves extras at scale 1 (or the usual portion) with no components; `weekDemand` counts extras like meals; the 033 loader and view gain `extras` under their cell's facets. If 032g passes ~700 lines, the Rotina/Semana UI moves to 032h.

## Copy (pt-PT)
- **032b** `screens.me.leftovers.*`: `title` "Sobras" · `label` "Como sobras reaquecidas" · `hint` "Se estiver ligado, o Prato pode pôr-te sobras de uma refeição anterior ou porções feitas em lote, por exemplo na marmita. Vale para as semanas geradas a partir de agora." · `note` "Esta preferência é só tua. A outra pessoa vê apenas que refeições da semana são sobras." · `saved` "Preferência guardada." · `failed` "Não foi possível guardar a preferência. Tenta outra vez." · `unconfirmed` "Não foi possível confirmar a preferência guardada. Tentamos outra vez quando houver ligação." · `offline` "Precisas de ligação para mudar esta preferência." · `loadFailed` "Não foi possível mostrar esta preferência."
- **032c/032d** `screens.week.*`: `leftover` "Sobras" · `leftoverFromLunch` "Sobras do almoço de {day}" · `leftoverFromDinner` "Sobras do jantar de {day}" ({day} from `weekdays.inName`) · `frozen` "Do congelador" · `cooksMoreOne` "Fazer a mais: dá para mais uma refeição." · `cooksMore` "Fazer a mais: dá para mais {n} refeições." · `swapSourceNote` "As refeições com sobras deste prato mudam também." · `swapLeftoverNote` "Ao trocar, esta refeição passa a ser cozinhada na hora."
- **032e**: `cooksMoreNextWeek` "Inclui {n} refeições da próxima semana." · `carryDrift` "A semana anterior mudou. Gera esta semana de novo para acertar as sobras."
- **032g**: `screens.routine.extras.title` "Sopa e sobremesa" · `starter` "Fazer sopa para vários dias" · `starterHint` "Uma panela de sopa dá para as entradas de dois ou três dias." · `dessert` "Fazer sobremesa caseira para vários dias" · `dessertHint` "Uma sobremesa feita em casa dá para vários dias." · `screens.week.extraSoup` "Sopa" · `screens.week.extraDessert` "Sobremesa" · `tags.dessert` "Sobremesa"

## Test plan
- **Property (032a, fast-check ≥ 200 runs, 030 arbitraries extended with rhythm, prefs and freezer)**:
  - L1 `checkWeek(generateWeek(i))` is empty. L2 every leftover has its root's recipe, an earlier root, `eaters ⊆`, all eaters accepting, an age within limit (with `freezes` beyond fridge days) and ≤ 6 dependents per root; `cooksFor` equals `cooksForOf`. L3 a decliner never eats a leftover. L4 `noCookTime` cells are only ever leftovers.
  - L5 `leftoverPlan` is invariant under any change to rules, sensitivities, blocked or excluded foods. L6 G2/G3 determinism and order invariance hold. L7 G7 holds for equal recipe ids **and** equal `leftoverOf`. L8 single-fault injection, one per new `badLeftover` reason plus `noLeftovers`. The G8 perf bound is kept.
- **Golden and examples (032a)**: 030a fixtures with nobody accepting give byte-identical output. Examples: the owner lunch-box pattern, a busy Thursday fed from Wednesday, batch Wed+Sun with fridge 3, the freezer with and without `freezes`, and B declining.
- **Contract (032b/032c/032e, PGlite, H1 A/B + H2 C)**:
  - AC6 bodies and errors; A's PATCH leaves B and C rows byte-identical; `members()`, the MCP digest and `MCP_CAPABILITY_KEYS` are unchanged.
  - Generating with B declining gives B no leftovers; B turning it off after generation still lets A's swap succeed (snapshot). Twin run for the `cooksFor` projection; a tampered stored `cooksFor` → 500 `week_doc_invalid`. Swapping a source moves its leftovers; swapping a leftover detaches it.
  - 032e: W's `ahead` lines are on W's list and not on W+1's; drift appears after W changes.
- **Property (032f)**: extras never push a plan eater above `band.hi` at the chosen scale; batch servings never go below 0; `checkWeek(generate)` is empty.
- **E2E (032b, 032d, 032g; two contexts, 360 px, axe light/dark)**: A turns "Como sobras reaquecidas" off and it persists, with B unaffected; on a lunch-box day, Semana shows "Sobras do jantar de …" on A's lunch box and "Fazer a mais" on the dinner; the Rotina soup switch gives "Sopa" rows over several days.

## Out of scope
"Sobrou alguma coisa?" and unplanned leftovers (050/045) · leftover-aware suggestions (038) · "Ajustar" moves with leftovers following (037, which reuses `cooksForOf`) · thaw and lunch-box reminders (053, via `leftoverInfo`) · freezer inventory beyond 7 days · guests (036) · the preference over MCP · extras other than soup or dessert (sides).

## Risks / notes
- **Inference** (ADR-042 residual): pruning can depend on an eater's private constraints, so a cell being a leftover reveals as much as the pick. Cook totals reveal an extra amount, but never which cell it is for when meal names are hidden.
- **Food safety**: fridge days are the household's choice (1–4); the freezer needs `freezes` and caps at 7 days; a frozen meal is labelled "Do congelador".
- **Sunday-only batch**: a Sunday-only batch covers nothing in its own week until 032e lands, so ship 032c–032e close together.
- **Backlog**: 037 deps 032 → 032c; 053 deps 032 → 032d; add notes on 034a (cook lines) and 034c (labels).

## Owner questions (defaults applied unless the owner objects)
1. Is "Como sobras reaquecidas" on by default for everyone? **Default: yes**; each person can turn it off in Eu.
2. On a lunch-box day, is the previous dinner cooked in a bigger amount when the dish is packable, with a quick packable dish otherwise? **Default: yes** (ADR-035).
3. Do busy or no-time meals get leftovers under any rhythm? **Default: yes.**
4. With "Congelar porções" on, can dishes tagged "Congela bem" be eaten up to 7 days after cooking? **Default: yes.**
5. Can the cook see the total amount, including the other person's lunch-box portion, even when that person hides meal names? **Default: yes** (they need it to cook).
6. Does a change to the preference apply only to weeks generated afterwards? **Default: yes.**
7. Can a Sunday batch cover the start of the next week, bought in the week it is cooked? **Default: yes.**
8. Are soup and homemade dessert batches off until switched on in Rotina, with at most 6 reheated meals per cook? **Default: yes.**

## Decision record
ADR-094 in `docs/decisions.md`.
