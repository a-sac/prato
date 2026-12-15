---
id: 036
slug: guests
milestone: M3
critical: false        # no DB migration (an optional key in the existing household `week_plan.doc` jsonb; stored docs are not rewritten); no auth or MCP change; guests are anonymous household data with no member link, written through the existing household CAS update (no `week_plan_person` write, no `sdb.weekPlanning` read); guest portions only scale cooking and grocery quantities and never enter a `Serving`, `PrivateServing`, compliance, plan fit or `checkWeek` (property-tested invariance, G6). Review note: if 042c is merged first, 036b adds one household field to its trusted `groceryInput`; that diff gets the 042c reviewer
deps: [031]            # parts also need 033b/033c/033d and 040b, all done
blocked_on: ""
---

# 036 — Guests per meal

About 1,150 changed lines with tests, so the item is split in three. Build order **036a → 036b → 036c**.

| part | what | deps | critical | ~lines |
|---|---|---|---|---|
| 036a | Domain (pure): `MealGuests`, `parseGuests`, `guestParts`, `partsAt`, `setGuests`, `carryGuests`, `loadWeekDoc`/`weekViewFor`/`weekDemand` changes, property tests | 031, 033a, 040b | no | 420 |
| 036b | `PUT /api/weeks/:start/meals/:key/guests`, generate carries guests, `WeekApi.setGuests`, `parseWeekBody`; contract and privacy tests | 036a, 033d | no | 340 |
| 036c | Semana: guest chip, "Convidados" button, `GuestSheet`, undo, pt-PT copy; component tests and e2e at 360px | 036b, 033c | no | 390 |

## Goal
When people come for lunch or dinner, the household has to scale the dish and the shopping by hand. With this item, one tap on a planned meal in Semana adds guests (adults, children, an optional portion), and cooking quantities and the list's demand follow at once, with no regenerate and no Claude. Guests are not people in Prato: there are no names and no health data, only counts and an optional note the whole household sees. They never touch any member's plan, portions or plan fit. (Effort: one sheet replaces mental arithmetic. Real life: covers the unexpected dinner.)

## Acceptance criteria
- [ ] AC1 Model (036a, `servings/guests.ts`). `MealGuests = { date, meal: 'lunch'|'dinner', adults, children, scale, label }`. `adults` and `children` are integers 0–10, with a sum of 1–10 (`GUEST_BOUNDS.maxPerMeal`). `scale` ∈ `PREF_SCALES` (0,5–2 in quarter steps, default 1) applies to each adult. Each child is `GUEST_BOUNDS.childScale` = 0,5 dose. `label` is `null` or trimmed plain text (`isPlainText`, no line breaks) of 1–40 chars. The shape has no member, person or name field.
- [ ] AC2 Parse (036a). `parseGuests(input: unknown)` is strict and total. It returns `Result<GuestsInput | null, 'INVALID_GUESTS', GuestIssueCode>`, where `null` means "remove". It accepts exactly `{ adults, children, scale, label }`; an extra key (e.g. `memberId`, `name`) or a non-integer gives `badShape`, an off-grid scale `badStep`, sum > 10 `outOfBounds`, and a bad label `badText`. A sum of 0 is `null` (remove). An empty or whitespace label becomes `null`.
- [ ] AC3 Served parts (036a). `guestParts(g)` = `adults` × `{ scale, components: [] }` then `children` × `{ scale: 0.5, components: [] }`. `partsAt(doc, key)` = the members' household servings for `key` (or 040b's fallback of one dose per eater), followed by the guest parts of the **home cell** (the shared or individual cell) at that `(date, meal)`. A lunch box never has guests. `partsAt` is the only way any consumer (040b, 034a `cookLines`, 032's cook totals over `cooksFor`) builds the parts of a meal.
- [ ] AC4 Demand (036a). `WeekDemandInput` gains a **required** `guests: readonly MealGuests[]`, so every caller has to pass the week's guests or `[]`, and the compiler finds a missed caller. Given a home cell at Sat dinner (recipe 4 servings, 400 g rice, two members at scale 1) and guests `{ adults: 2, children: 1, scale: 1 }`, When `weekDemand` runs, Then rice demand is 400 · (2 + 2 + 0,5) / 4 = 450 g. Guests on an unfilled cell, or on a cell whose leftover root is before `from`, add nothing. `use` stays as today: a recipe id only on shared cells. Output lines carry no date, meal, label or count.
- [ ] AC5 Week doc (036a). `WeekDoc.guests?: readonly MealGuests[]`. `loadWeekDoc` accepts the key as absent (= none) or as an array of ≤ 14 closed entries. Each entry must have a date in the week (`badDate`), a unique `(date, meal)` (`duplicateKey`), a home cell at that `(date, meal)` in `meals` (`badKey`) and valid AC1 values (`badShape`/`outOfBounds`). Writers omit the key when there are no guests. `WEEK_DOC_VERSION` stays 1, and every stored week still loads unchanged.
- [ ] AC6 Writes (036a). `guestCell(meals, key, viewer)` returns the cell the viewer may give guests to: a shared cell, or the viewer's own individual cell when it is the meal's home cell (smallest key; a second solo eater at the same meal gets `null`; ADR-106). Any other key returns `null`. `setGuests(doc, cell, input | null)` replaces or removes the entry for `(cell.date, cell.meal)`, keeps entries sorted (date, then lunch before dinner) and changes no other field, so `approvedBy`/`approvedAt` stay as they are (no `afterEdit`). `carryGuests(prev, meals, today)` keeps the entries with `date ≥ today` that still have a home cell.
- [ ] AC7 View (036a/036b). `WeekView.guests` lists every entry for every member: they are household data. `GET /api/weeks/:start` returns `guests` (`[]` when none). `parseWeekBody` reads it, and a missing key reads as `[]`.
- [ ] AC8 Route (036b). `PUT /api/weeks/:start/meals/:key/guests` takes a body of exactly `{ rev, guests }`, where `guests` is the AC2 object or `null`. It is behind the session, origin guard and the existing 16 KiB limit, and has a route-coverage entry. Answers:
  - Success: `200 { week }`, the caller's projection with `rev + 1`.
  - Same value as stored: `200 { week }`, nothing written, `rev` unchanged.
  - A bad body or AC2 failure: `400 INVALID_BODY`.
  - Neither this nor next Lisbon week: `400 WEEK_OUT_OF_RANGE`.
  - No stored week: `404 WEEK_NOT_FOUND`.
  - `guestCell` returns `null` (unknown key, lunch box, another member's individual cell, key > 120 chars): `404 MEAL_NOT_FOUND`, byte-identical in every case.
  - `rev` mismatch: `409 WEEK_STALE`.
  - Stored doc fails to load: 500 `week_doc_invalid`.

  The write is `sdb.shared.update('week_plan', …)` with CAS on `rev`, as `approve` does.
- [ ] AC9 Regenerate (036b). When a readable stored week exists, `generate` stores `carryGuests(stored.doc.guests, newDoc.meals, today)`. The regenerate dialog says so (Copy).
- [ ] AC10 List (036b, interaction with 042c). A guest write bumps `week_plan.rev`, so 042c's stamp changes and Compras shows "A semana mudou depois de fazer a lista." with "Atualizar lista". The list never updates by itself (ADR-091 Q2). Whichever of 036b and 042c merges second makes `groceryInput` return the household doc's `guests` (no person data), passes them to `weekDemand` (AC4 enforces this at compile time), and adds the contract test "list after adding 2 adults has larger meal lines; removing them restores the previous lines". 035d's `groceryDiff` passes `doc.guests` in the same way.
- [ ] AC11 Leftovers (interaction with 032, pending). Guests eat where they are entered. Guests on a leftover cell grow the source's cook through `partsAt` over its `cooksFor` (032c/034a use `partsAt`), and weekDemand counts them at the root's date. Guests never change `leftoverOf`, `cooksFor`, fridge days or who accepts leftovers. Extras (032g) do not count guests in v1.
- [ ] AC12 Screen (036c). Each home cell row in Semana shows:
  - when the cell has guests, a chip (`UsersRound` icon + text, DR-15), visible to every member: "Convidados: 2 adultos e 1 criança" (`Intl.ListFormat` pt-PT), plus " · {nota}" when there is a note;
  - on cells passing `guestCell` for the viewer, a "Convidados" button (≥ 44 px, `aria-label` "Convidados no {meal} de {day}"). It opens `GuestSheet` (React Aria modal, lazy as `SwapSheet`, visible "Fechar").

  The sheet holds:
  - native selects "Adultos" (0–10, prefilled with the stored value or 1, DR-2) and "Crianças" (0–10, hint "Cada criança conta como meia dose.");
  - "Porção de cada adulto" (the seven `screens.me.portion.options` labels, default "Uma dose");
  - a text field "Nota (opcional)" (`maxLength` 40, `autocomplete="off"`, hint);
  - the primary "Guardar", and "Remover convidados" when guests exist.

  Validation runs on submit (DR-24): sum 0 with nothing stored gives "Indica pelo menos um convidado.", and sum > 10 gives "No máximo 10 convidados por refeição.". Errors are on the field and focused. On success the sheet closes, focus returns to the button, and a status near the cell says "Convidados guardados." or "Convidados removidos.", with "Desfazer" for ≥ 5 s (DR-30). Undo re-PUTs the previous value with the new `rev`. A 409 re-reads the week and shows `screens.week.stale`. Offline, the sheet shows the warning "Precisas de ligação para mudar os convidados." and "Guardar" is `aria-disabled`.
- [ ] Privacy (G6, contract). Guests carry no member id. Adding, changing or removing guests leaves these byte-identical: every `week_plan_person` row, every member's `Serving`/`PrivateServing`, `mine` (servings, fits, adapted) for every viewer, `checkAll` results, swap options, approvals and plan-fit state. A and B see the same `guests`. On another member's individual cell, guests and their note are household data, while the dish stays under that member's `mealName` facet as today. Household C (H2) gets `WEEK_NOT_FOUND`/`MEAL_NOT_FOUND` and never changes H1 rows (snapshot diff). The route takes no household or person id. The note never goes to MCP, logs or the shopping list.
- [ ] pt-PT copy / a11y: every string is in `pt-PT.ts` under `screens.week.guests` (Copy). Copy uses tu, sentence case, AO90 and neutral wording. Selects are native, 44 px tall, with 16 px text and visible labels, and hints are linked by `aria-describedby`. Status messages go to a persistent `role="status"` region and errors to `role="alert"`. There is no horizontal scroll at 360 px or at 200 % text. Axe is clean in light and dark with the sheet open, Escape closes the sheet, and the Design rules checklist passes.
- [ ] Token budget: N/A. No MCP tool, schema, digest or capability change. `token-budget.test.ts` and `MCP_CAPABILITY_KEYS` stay unchanged and green.

## Design
- **Domain (036a)**:
  - `servings/guests.ts`: `GUEST_BOUNDS { maxPerMeal: 10, childScale: 0.5, labelMax: 40, maxEntries: 14 }`, `GUEST_ISSUE_CODES`, `MealGuests`, `GuestsInput`, `parseGuests`, `guestParts`, `guestTotal` (Σ scale).
  - `week/guests.ts`: `homeCellKey(meals, date, meal)`, `guestCell`, `setGuests`, `carryGuests`, `partsAt`.
  - Edits:
    - `week/types.ts`: `WeekDoc.guests?`, `WeekView.guests`.
    - `week/load.ts`: AC5.
    - `week/view.ts`: copy `guests`.
    - `grocery/demand.ts`: `guests` input, using the same `homeCellKey`.
    - Exports in `servings/index.ts`, `week/index.ts` and `src/index.ts`.
  - No new dependency.
- **API (036b)**:
  - `server/weeks/service.ts`: `setGuestsFor(sdb, start, key, guests, rev, deps)` (in-range check, `readStored`, `guestCell`, `setGuests`, build `viewOf` before the write, CAS update) and the `carryGuests` line in `generate`.
  - `server/routes/weeks.ts`: the `PUT` route.
  - `src/week/api.ts`: `setGuests(start, key, guests | null, rev): Promise<WeekResult>`, plus `guests` in `WeekView` and `parseWeekBody`.
- **DB**: none. There is no migration. `week_plan.doc` already holds jsonb, and stored docs are not rewritten.
- **UI (036c)**:
  - New `src/week/GuestSheet.tsx` and `src/week/GuestChip.tsx`.
  - `DayCard.tsx`: chip and button on home cells, with feedback through the existing `feedback` slot.
  - `screens/Semana.tsx`: sheet state, `setGuests` mutation and undo, reusing the swap feedback and stale handling.
  - States: loading and error are Semana's own. There are no extra loading or empty states.
- **Docs**: `docs/domain-model.md` (week doc `guests`), `docs/screens.md` (Semana), backlog rows 036a–c. The 029 spec's "036 adds `guests` to `MealContext`" is superseded by ADR-106.

## Copy (pt-PT, `screens.week.guests`)
- `open` "Convidados"; `openFor` "Convidados no {meal} de {day}"; `title` "Convidados"; `subtitle` "{meal} de {day}".
- `adults` "Adultos"; `children` "Crianças"; `childrenHint` "Cada criança conta como meia dose."
- `portion` "Porção de cada adulto"; `portionHint` "Em doses da receita. Uma dose é o que a receita indica por pessoa."
- `note` "Nota (opcional)"; `noteHint` "Por exemplo: jantar de anos. Toda a casa vê esta nota."
- `save` "Guardar"; `remove` "Remover convidados"; `close` "Fechar"; `saving` "A guardar…".
- `saved` "Convidados guardados."; `removed` "Convidados removidos."; `undo` "Desfazer".
- `adultsCount` { one "1 adulto", other "{n} adultos" }; `childrenCount` { one "1 criança", other "{n} crianças" }; `chip` "Convidados: {list}"; `chipNote` "Convidados: {list} · {note}".
- `none` "Indica pelo menos um convidado."; `tooMany` "No máximo 10 convidados por refeição."; `needsConnection` "Precisas de ligação para mudar os convidados."
- Changed: `screens.week.regenerateBody` "A proposta atual e as trocas feitas são substituídas, e as aprovações recomeçam. Os convidados ficam, exceto em refeições em que já ninguém come em casa."

## Test plan
- **Property (036a, fast-check ≥ 200 runs, 030/031/033a/040b arbitraries plus a `MealGuests` arbitrary on home cells)**:
  - G1 linearity: per (key, unit), `weekDemand(with) − weekDemand(without)` = Σ over counted guest cells of `guestTotal · qty / servings` (relative tolerance 1e-9). Component lines and the multiset of q.b. lines are unchanged.
  - G2 zero: `guests: []` gives output byte-identical to the pre-036 golden fixtures.
  - G3 monotone in adults, children and scale.
  - G4 skipped: unfilled cells, roots before `from`.
  - G5 anonymity: a planted `"§"` label and the counts never appear as fields of the output.
  - G6 privacy invariance (Privacy AC) over `setGuests`, for both viewers.
  - G7 `parseGuests` is total; it accepts exactly the grid, and parse ∘ serialise is the identity.
  - G8 `carryGuests` returns a subset, is idempotent, and every kept entry loads.
  - G9 `cookQuantities(r, partsAt(doc, k)).servings` = members' Σ scale + adults·scale + children·0,5.
  - G10 `loadWeekDoc` accepts every doc produced by `setGuests`. Each malformation gives its code (extra key, duplicate `(date, meal)`, orphan entry, 15 entries, sum 11).
- **Unit**: the AC4 example; guests on an individual cell (no `use`); guests on a leftover cell counted at the root date; `guestCell` matrix.
- **Contract (036b, pglite, H1 A/B + H2 C)**:
  - AC8: every code, the byte-identical 404 matrix, the no-op write with `rev` unchanged, approvals kept.
  - Snapshot diff: only `week_plan` changes, and every `week_plan_person` row is byte-identical.
  - B's `GET` shows A's guests.
  - AC9: carry and drop on regenerate.
  - C isolation.
  - `parseWeekBody` over real bodies, with and without `guests`.
  - Route coverage; `MCP_CAPABILITY_KEYS` and tool definitions unchanged.
  - AC10's list test in whichever of 036b and 042c merges second.
- **Component (036c, fake `WeekApi`)**: chip text (singular, plural, note); button only on `guestCell` cells; prefill; both validation errors; save, undo, remove; 409 path; offline.
- **E2E (Playwright, two contexts, 360 px, axe light/dark)**: A generates; opens "Convidados" on a shared dinner, sets 2 adults, 1 child, "Jantar de anos", saves; the chip shows "Convidados: 2 adultos e 1 criança · Jantar de anos". B sees the chip and has no button on A's individual cells. A taps "Desfazer" and the chip is gone. Escape closes the sheet and focus returns. After 042c: A makes the list, adds guests, and Compras shows "Atualizar lista".

## Out of scope
Guests over MCP (`plan` action and digest line; a later item with its own token budget) · guests' allergies, dislikes or names (no personal data about guests) · recurring guests in Rotina (e.g. every Sunday lunch; possibly via 029h events) · weeks not yet generated or after next week · guests on lunch boxes, breakfast or snacks, or when no member eats at home · the planner choosing a dish for guests and suggestion cards on guest changes (038) · a "com convidados" line on Hoje (034c) and logging guests (050) · guests eating extras (032g).

## Risks / notes
- **Rollback**: an older build fails closed (500, regenerate only) on a week that has guests. Writers omit the key when it is empty, so only weeks with guests are affected.
- **Land order**: 034a, 032c and 042c are pending. The required `guests` input and the single `partsAt` helper make a missed wiring a compile error or a failing G9, not a silent under-buy.
- A guest edit on a past day is allowed and harmless: demand skips past days. It still bumps `rev`, so "Atualizar lista" can appear with no change in lines.
- Guests on A's solo meal tell B that A has guests that day. Guests are household data (owner question 4), and the dish stays hidden.

## Owner questions (defaults applied unless the owner objects)
1. Guests are added on the planned week in Semana and count at once, so they are not in Rotina and a week has to be generated first. **Default: yes.**
2. Each child counts as half a dose. Adults count as one dose, changeable per meal from half a dose to two doses (one value for all adult guests). **Default: yes.**
3. A meal can have at most 10 guests. **Default: yes.**
4. Either of you can add guests to shared meals, and only you to meals you eat alone (as with swaps). Both of you see the guests and the note. **Default: yes.**
5. Adding guests does not reset approvals, but a list already made shows "Atualizar lista". **Default: yes.**
6. Guests do not change the planned dish. Suggestions come later (038). **Default: yes.**

## Decision record
ADR-106 in `docs/decisions.md`.
