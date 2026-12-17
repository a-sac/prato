---
id: 029d
slug: rotina-quem-cozinha-ritmo
milestone: M2
critical: false        # UI over 029b's reviewed API and 029c's write path; shared logistics only (ADR-016); no auth, schema, scoping or nutrition maths
deps: [029c]
blocked_on: ""
---

# 029d — Rotina da casa: who cooks and cooking rhythm

## Goal
After 029c the planner knows the equipment and who is home, but every household still plans with the default cooking capacity (anyone, 30 min on weekdays, 60 at weekends) and the "cook every meal" rhythm. This item adds the two remaining sections that shape a first week: "Ritmo de cozinha" (kind, batch days, fridge days, freezer) and "Quem cozinha" (cook and minutes per day and meal). Either member sets them once in the app, with no Claude usage (DR-1). 028's onboarding reuses both sections. It builds on 029c's save model (ADR-068) and adds no new pattern beyond the proposed ADR at the end.

## Acceptance criteria
- [ ] AC1 Order. Given `/eu/rotina`, the `h2` sections are, in order: "Equipamento", "Ritmo de cozinha", "Quem cozinha", "Presenças habituais". Each new section is a `section` named by its `h2` (`aria-labelledby`) and shows the shared line "A casa toda vê e pode alterar isto." (lucide `Users`, `aria-hidden`), its hint and its own `SectionStatus`.
- [ ] AC2 Rhythm kind. Hint: "Como costumam organizar-se na cozinha." A `fieldset` (sr-only legend "Ritmo de cozinha") of 4 native radios in full-width rows (≥ 44 px, the whole row is the `label`, the hint linked with `aria-describedby`), in this order:
  - `everyMeal` "Cozinhar todas as refeições", hint "Cada refeição é feita no próprio dia."
  - `cookOnceEatTwice` "Cozinhar uma vez, comer duas", hint "O que se cozinha dá para duas refeições."
  - `everyFewDays` "Cozinhar a cada poucos dias", hint "Cozinha-se de poucos em poucos dias e nos outros come-se o que ficou feito."
  - `batch` "Cozinhar em lote", hint "Cozinha-se muito em 1 a 3 dias e o resto da semana vem do frigorífico ou do congelador."

  Choosing a kind sends `[{ op: 'setRhythm', rhythm }]` with the whole displayed rhythm and the new `kind`; `batchDays` is kept as it is, except that choosing `batch` with no days sends `batchDays: [6]` (Sunday, DR-2), so it never fails with `emptyBatchDays`.
- [ ] AC3 Batch days. Only while the displayed kind is `batch`: a `fieldset` with legend "Dias para cozinhar em lote" and the hint "Escolhe até 3 dias." (linked to the fieldset), 7 `ChoiceChip` checkboxes labelled with `weekdays.long.*` Monday→Sunday. Toggling sends `setRhythm` with that day added or removed (whole rhythm). With 3 days checked, the other 4 chips are `aria-disabled="true"` (still focusable, dashed border, text contrast unchanged) and a change on them sends nothing. Unchecking the last day sends nothing and shows "Escolhe pelo menos um dia para cozinhar em lote." (029c's local apply check, danger tone).
- [ ] AC4 Fridge days. A native `SelectField` "A comida feita aguenta no frigorífico", options "1 dia", "2 dias", "3 dias", "4 dias" (values 1–4), hint "O Prato não conta com comida feita há mais tempo do que isto.", shown for every kind. A change sends `setRhythm` with the new `fridgeDays`.
- [ ] AC5 Freezer. When the displayed equipment includes `freezer`: `SwitchField` "Congelar porções", description "Guardar porções no congelador para outras semanas.", `pending` false; a change sends `setRhythm` with the new `useFreezer`. Without `freezer`: no switch, and the line "Para congelar porções, marca o Congelador em Equipamento." Unchecking Congelador in "Equipamento" hides the switch at once (overlay) and keeps 029c AC3's two-op request.
- [ ] AC6 Who cooks layout. Hints: "Quem costuma cozinhar e quanto tempo há em cada refeição de uma semana normal." and "Com {n} min ou menos, o Prato sugere pratos rápidos ou sobras." (`n = QUICK_MAX_MINUTES`). A list of 7 days (not a table), each day's visible name (`weekdays.long.*`) then a lunch and a dinner `fieldset` with the visible legend "Almoço"/"Jantar" and the accessible name "Almoço de segunda" (`{refeicao} de {dia}`, starts with the visible text, WCAG 2.5.3). Inside, two native `SelectField`s side by side when they fit (`flex-wrap`, each `min-w-36 flex-1`), stacked at 200 % text.
- [ ] AC7 Cook select. Label "Quem cozinha". Options: "Qualquer um" (`either`), then "{nome} (tu)" for the caller, then the other members in `GET /api/household` order (names only, ADR-031; the same member filter as 029c's `patternMembers`). If the stored cook is neither `either` nor a shown member, an extra selected option "Outra pessoa" is added (the screen never shows a value it does not hold). With fewer than 2 shown members the select is not rendered. A change sends `[{ op: 'setCooking', weekday, meal, capacity: { cook, minutes } }]` with the displayed `minutes`.
- [ ] AC8 Minutes select. Label "Tempo para cozinhar". Ladder 0, 10, 15, 20, 30, 45, 60, 90, 120, 180, 240; 0 reads "Sem tempo para cozinhar", the rest `formatMinutes` ("10 min", "1 h 30 min"). A stored value off the ladder (any valid multiple of 5) is added as an extra option in sorted position. A change sends `setCooking` with the displayed `cook` and the new `minutes`. Two quick changes in the same meal compose (the second uses the overlaid value of the first).
- [ ] AC9 Save model and errors: exactly 029c AC5–AC6 (immediate overlay through `applyHouseholdOps`, serialised writes, "A guardar…"/"Guardado." in the section that sent the op, 400/409/401/network/offline mapping, server text never rendered). A 400 `needsFreezer` from a partner's concurrent change shows "Para congelar porções, marca primeiro o Congelador no equipamento." in "Ritmo de cozinha".
- [ ] Privacy: shared logistics only (ADR-016). No new endpoint or query; requests carry no person id except `cook` inside `setCooking` (a household member or `either`, checked by 029b). The member list shows names only.
- [ ] pt-PT copy / a11y: every string above in `pt-PT.ts` under `screens.routine.rhythm.*` / `screens.routine.cooking.*` (i18n lint green); tu or impersonal, sentence case, AO90, neutral. Every radio row, chip, select and switch ≥ 44 px with ≥ 8 px gaps (DR-4); visible focus ring; aria-disabled state shown by a dashed border and not by colour or opacity alone (DR-15). No horizontal scroll at 360 px and 200 % text; axe clean in light and dark; follows the Design rules checklist in `docs/design-system.md`.
- [ ] Token budget: N/A (no MCP change).

## Design
- **Domain (pure)**: none new. Reuse `CookingRhythm`, `Capacity`, `HouseholdOp` (`setRhythm`, `setCooking`), `CONTEXT_BOUNDS` (`fridgeDays`, `batchDays.max`), `QUICK_MAX_MINUTES`, `applyHouseholdOps`.
- **API / MCP / DB**: none (029b as is).
- **UI**:
  - `src/context/rhythm.ts` (pure, app-side, no React): `RHYTHM_KINDS` (display order), `MINUTES_LADDER`, `minutesOptions(current): number[]` (ladder ∪ {current}, sorted, unique), `chooseKind(rhythm, kind): CookingRhythm` (AC2 prefill), `toggleBatchDay(rhythm, day, on): CookingRhythm | null` (`null` when adding a 4th day), `cookOptions(members, current): { value, label }[]` (AC7, incl. "Outra pessoa"). Label maps `KIND_LABEL`/`KIND_HINT: Record<CookingRhythm['kind'], MessageKey>` (exhaustive).
  - `src/context/RhythmSection.tsx` (~110 lines): kind rows (a local `KindOption`, not a shared component), batch-day chips, fridge `SelectField`, freezer `SwitchField` or the hint line. `src/context/CookingSection.tsx` (~90 lines): day list with the two selects. Both use `useHouseholdContextWrite('rhythm' | 'cooking', stored)`; `query.ts` `Section` gains `'rhythm' | 'cooking'`.
  - `Rotina.tsx` renders the sections in AC1 order; `CookingSection` gets `names.data.members`. `ChoiceChip` gains the aria-disabled style (`has-[[aria-disabled=true]]:border-dashed cursor-not-allowed`). `SelectField`, `SwitchField`, `SectionStatus`, `formatMinutes` and `labelEquipment` (both in `src/recipes/format.ts`), `WEEKDAYS`/`WEEKDAY_LONG`/`WEEKDAY_IN_NAME` reused. No new dependency.
- **Copy** (`screens.routine`): `rhythm.title` "Ritmo de cozinha", `rhythm.hint`, `rhythm.kind.{everyMeal,cookOnceEatTwice,everyFewDays,batch}` and `rhythm.kindHint.*` (AC2), `rhythm.batchDays` "Dias para cozinhar em lote", `rhythm.batchDaysHint` "Escolhe até 3 dias.", `rhythm.fridgeDays`, `rhythm.fridgeDaysHint` (AC4), `rhythm.fridgeOne` "1 dia", `rhythm.fridgeMany` "{n} dias", `rhythm.freezer` "Congelar porções", `rhythm.freezerHint`, `rhythm.noFreezer` (AC5); `cooking.title` "Quem cozinha", `cooking.hint`, `cooking.quickHint` (AC6), `cooking.group` "{refeicao} de {dia}", `cooking.cook` "Quem cozinha", `cooking.either` "Qualquer um", `cooking.unknownCook` "Outra pessoa", `cooking.minutes` "Tempo para cozinhar", `cooking.noTime` "Sem tempo para cozinhar". The caller label reuses `pattern.self` "{nome} (tu)".
- **Size**: ~560 changed lines (sections ~200, `rhythm.ts` ~50, catalog ~40, Rotina/query/chip ~10, unit and component tests ~200, e2e ~50, docs ~10). If it passes 750, move the freezer switch and fridge select to a follow-up.

## Test plan
- **Property tests** (fast-check, fixed seed, `src/context/context.test.ts`): `minutesOptions(m)` for every valid `m` (0–240, step 5) contains `m` and the whole ladder, sorted, no duplicates; `chooseKind` over any valid rhythm and kind returns a rhythm that `validateHouseholdContext` accepts (with `freezer` equipment when `useFreezer`) and never `batch` with no days; `toggleBatchDay` never yields more than 3 or duplicate days; label maps cover every kind.
- **Component** (`src/screens/rotina.test.tsx`, existing `setup` and `fakeContext`, members "Ana"/"Bruno"):
  - AC1 section order by `h2`; each new section has its own region and status.
  - AC2 each kind sends one `setRhythm` with the whole rhythm; `batch` from empty days sends `[6]`; leaving `batch` keeps `batchDays` (re-choosing `batch` restores them, no prefill).
  - AC3 chips only with `batch`; 4th chip `aria-disabled` and no request; last-day uncheck shows the message and sends nothing.
  - AC4 fridge options and op; AC5 switch only with Congelador; Congelador uncheck hides it and the request holds both ops.
  - AC6 group names "Almoço de segunda"/"Jantar de domingo"; 7 days. AC7 options order with "(tu)" first after "Qualquer um"; one-member household has no cook select; a stored cook outside the shown members shows "Outra pessoa" selected; `setCooking` keeps the displayed minutes. AC8 ladder texts, off-ladder 25 listed in order, two quick changes compose (second request carries the first's cook).
  - AC9 `needsFreezer` 400 message in the rhythm section; "Guardado." only in the section that sent the op; axe clean with the batch-days fieldset open.
- **Contract tests**: none new; fake fixtures pass `parseHouseholdContextResponse`.
- **E2E** (extend `e2e/rotina.spec.ts`, `mobile-360`, every write an idempotent set and restored at the end):
  1. A chooses "Cozinhar em lote" → Domingo checked → "Guardado." in "Ritmo de cozinha"; reload → still `batch` with Domingo; restore the original kind.
  2. A sets "Tempo para cozinhar" of "Jantar de segunda" to "1 h 30 min" → "Guardado."; B (second context) opens the screen and sees it; A restores.
  3. Targets test: a kind row, a select and (when shown) the switch ≥ 44 px. The existing axe/360 px/200 % loop now covers the new sections; keyboard: change the minutes select with the keyboard.

## Out of scope
029e (this week, "Doente"), 029f (events, holidays); how the planner uses the rhythm, leftovers and freezer (032); a coverage summary such as "a semana toda está coberta" (032/033); holiday weekdays using Saturday's capacity (shown by 033, not here); onboarding wiring (028).

## Risks / notes
- **`critical: false`**: same reasoning as 029c; the cook id is validated as a household member server-side (029b).
- **Long screen**: 14 meal groups here plus 14 per member in "Presenças habituais". If 033's usability check finds it too long, both lists move into native `<details>` per day (029c note).
- **Rhythm semantics** are only described in the hints; 032 implements them. If 032 changes what a kind means, it updates these hints.
- Fixtures and names are synthetic; never read `data/`.

## Decision record
ADR-070 in `docs/decisions.md`.
