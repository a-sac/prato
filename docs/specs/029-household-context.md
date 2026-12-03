---
id: 029
slug: household-context
milestone: M2
critical: false        # pure domain read model; the privacy classification is enforced by 029b (critical)
deps: [001]
blocked_on: ""
---

# 029 — Household context: domain model and week resolution

The full item (model, resolution, validation, write ops, persistence, API and screens) is about 2,000 changed lines, so it is split into four. **029** (this spec) is the pure read side that 030, 032 and 038 consume: types, bounds, dates, defaults, `resolveWeek` and `diffWeeks`. It needs no DB, so it depends only on 001 and is not blocked by 012's approval. **029a** is the pure write side (validation and ops). **029b** covers persistence and the API (critical: a new person-scoped table and the shared/private split). **029c** covers the pt-PT screens. Their designs are settled below. The split is recorded in `docs/backlog.md`, and the shared/private decision is ADR-016.

## Goal
Plans fail when they ignore real life: who is home for lunch, who cooks tonight and for how long, whether there is an oven or a Bimby, holidays, a weekly football dinner. The planner (030), lunch boxes and quick meals (032) and change suggestions (038, ADR-009) need one deterministic answer to "for this date and meal: who eats at home, who takes a lunch box, who cooks and with how many minutes". This item defines the context model and that resolution as pure functions. It also makes one privacy rule structural: the shared result can never depend on a member's private modes.

## Acceptance criteria
Assumptions: if 020 has merged, reuse its `IsoDate`, `Issue` and `Result` (move them to `src/dates.ts` / `src/result.ts` if they are still under `plan-rules/`). Otherwise create those files as 020 specifies them, and 020 imports them. `Meal` is `'lunch' | 'dinner'`; if 020's `SlotKind` exists, `Meal = Extract<SlotKind, 'lunch' | 'dinner'>`. `PersonId` is a `string` alias, and `memberIds` (1–2 ids, owner first) comes from 012's `sdb.members()`. Small upstream renames do not change the behaviour below.

- [ ] AC1 Dates. `isIsoDate('2026-02-30') === false` and `isIsoDate('2028-02-29') === true`. `addDays(d, n)`, `daysBetween(a, b)` and `weekdayOf(d)` (Monday = 0 … Sunday = 6) use UTC calendar arithmetic only, with no clock and no time zone. Callers inject "today", and the server computes it in Europe/Lisbon (029b).
- [ ] AC2 Defaults. `defaultHouseholdContext(memberIds)` returns `v: 1`, no equipment, rhythm `{ kind: 'everyMeal', batchDays: [], fridgeDays: 3, useFreezer: false }`, cooking `{ cook: 'either', minutes: 30 }` for Mon–Fri lunch and dinner and `minutes: 60` for Sat–Sun, a weekly pattern of `home` for every member, meal and weekday, and empty `attendance`, `busy`, `modes` and `events`. `defaultPersonContext()` is `{ v: 1, modes: [] }`.
- [ ] AC3 Shape. `resolveWeek({ household, memberIds, start, own? })` returns `days`: 7 consecutive dates from `start`, each with `{ date, weekday, holiday, away, meals: { lunch, dinner } }`.
  - In each `MealContext`, every member has exactly one `attendance[memberId] = { value, source, eventId? }`.
  - `diners` (home), `lunchboxes` and `out` partition `memberIds`, in `memberIds` order.
  - `lunchbox` never appears at dinner.
- [ ] AC4 Attendance precedence, for member m, date d and meal k (first match wins, with `source` as given):
  1. an `attendance` override for (m, d, k): `override`;
  2. a household `away` mode covering d: `out`, `away`;
  3. a recurring event with effect `out` that includes m and occurs at (d, k): `out`, `event`, with `eventId`;
  4. the weekly pattern for m at (`weekdayOf(d)`, k): `pattern`. If a `holiday` mode covers d, a pattern `lunchbox` becomes `home` with source `holiday`.
- [ ] AC5 Recurrence. An event `{ anchor, every: 1 | 2, until?, meal }` occurs on `anchor + 7·every·i` (i ≥ 0) up to `until` inclusive, at its `meal` only. It never occurs before `anchor` and never on the off weeks of `every: 2`. Its weekday is `weekdayOf(anchor)`; there is no separate weekday field.
- [ ] AC6 Cook and minutes for (d, k):
  - Capacity is `cooking[weekdayOf(d)][k]`. On a `holiday` weekday, Saturday's capacity is used.
  - A diner's available minutes are `min(capacity.minutes, their busy cap)`. The busy cap is the lowest of their `busy` entry for d (it applies to both meals) and the `busy` events for them at (d, k). With no cap, it is infinite.
  - If `capacity.cook` is a diner with available > 0, that diner cooks. Otherwise the diner with the most available minutes cooks (ties go in `memberIds` order).
  - If nobody is a diner, or every diner has 0 minutes available, then `cook = null` and `minutes = 0`.
  - `minutes` is always the chosen cook's available minutes.
- [ ] AC7 Quick. `quick === (diners.length > 0 && minutes <= QUICK_MAX_MINUTES)`, where `QUICK_MAX_MINUTES = 20` (in `CONTEXT_BOUNDS`). 032 picks quick meals or leftovers from this flag.
- [ ] AC8 Private section. With `own = { viewerId, context }`, the result has `own: { viewerId, sick: IsoDate[], freeMeals: { date, meal }[] }`, holding only that week's dates, sorted. Without `own`, it has `own: null`.
- [ ] AC9 Diff. `diffWeeks(a, b)` returns `{ date, meal, kinds }[]` for every cell where `diners`, `lunchboxes`, `cook`, `minutes` or `quick` differ, with `kinds` drawn from those names in that fixed order. `diffWeeks(a, a)` is `[]`. 038 maps the result to affected meals.
- [ ] AC10 Robustness and purity. Entries that name a member not in `memberIds` are ignored, and so are unknown equipment keys. Deep-frozen inputs never throw. Two calls give deep-equal results. No export reads a clock or a random source (002's domain-purity lint stays green).
- [ ] Privacy:
  - **Shared logistics**, in the household document (both members read and write, ADR-016): equipment, cooking rhythm, weekly cooking (who and how many minutes), each member's weekly attendance pattern and one-off attendance, busy days (minutes only, with no reason or free text), the `holiday`/`away` modes and recurring events (their labels are visible to the household).
    - These are planning logistics, not safety-10 data. Shared lunches and dinners cannot be planned without them, and PRD scenario 4 ("não jantamos em casa") sets them for both members.
  - **Private**, in the person document (own only): `sick` (health status, safety 10) and `freeMeal` (diet or compliance, safety 8 and 10).
  - Training and athlete schedules never enter the context: they stay in the private v1.5 module.
  - Property R2: `days` is deep-equal for any `own` (including `null`) and any `viewerId`. `resolveWeek` takes no other member's private document, and `own` carries no member id other than `viewerId`.
- [ ] pt-PT copy / a11y: N/A here (no UI). The domain uses English codes only, and 029c maps them to catalog strings.
- [ ] Token budget (if MCP): N/A (no MCP change). 035's `plan.set_attendance` reuses 029a's `setAttendance` op. If 013b's `context` digest later adds a week line, it is counts only, comes from `days` (never `own` of another member) and stays inside the 800-token brief budget.

## Design
- **Domain (pure)**, `packages/domain/src/context/`:
  - `types.ts`:
    - `Weekday = 0 | … | 6`, `Meal`, and `Attendance = 'home' | 'out' | 'lunchbox'`.
    - `EQUIPMENT = ['oven', 'microwave', 'airFryer', 'bimby', 'pressureCooker', 'slowCooker', 'blender', 'grill', 'freezer'] as const`. 026's recipe equipment reuses this list and does not define its own.
    - `CookingRhythm { kind: 'everyMeal' | 'cookOnceEatTwice' | 'everyFewDays' | 'batch'; batchDays; fridgeDays; useFreezer }`.
    - `Capacity { cook: PersonId | 'either'; minutes }`.
    - `HouseholdContext { v: 1; equipment; rhythm; cooking: [7] × Record<Meal, Capacity>; pattern: Record<PersonId, [7] × Record<Meal, Attendance>>; attendance: { memberId, date, meal, value }[]; busy: { memberId, date, minutes }[]; modes: { id, kind: 'holiday' | 'away', from, to }[]; events: RecurringEvent[] }`.
    - `RecurringEvent { id; label; anchor; every; until?; meal; members; effect: 'out' | 'busy'; minutes? }`.
    - `PersonContext { v: 1; modes: ({ id, kind: 'sick', from, to } | { id, kind: 'freeMeal', date, meal })[] }`.
    - `MealContext`, `DayContext` and `ResolvedWeek`. Everything is `readonly`.
    - Subjects are named `memberId`, never `personId`, so they are never confused with 012's scope keys.
  - `bounds.ts`: `CONTEXT_BOUNDS`. Minutes are 0–240 in steps of 5; `fridgeDays` is 1–4; `batchDays` holds 1–3 distinct days; labels are 1–60 characters, trimmed; ranges are at most 62 days; `every` is 1 or 2. Caps: 400 overrides, 200 busy entries, 30 events, 20 household modes and 60 private modes. Also `QUICK_MAX_MINUTES`. 029a validates against these.
  - `defaults.ts`, `resolve.ts` (about 110 lines; `resolveWeek` and the internal `resolveMeal`), `diff.ts`, `index.ts`. `src/dates.ts` per the assumption. Re-export from `src/index.ts`.
- **API / MCP / DB / UI**: none in 029 (029b, 029c).
- **ADR-016** (recorded with this spec): the shared vs private split above; one validated jsonb document per household and per person, with op-based writes; either member edits shared logistics; and the defaults (Monday = 0, `QUICK_MAX_MINUTES` 20, lunch box at lunch only, Saturday capacity on holiday).
- **Files** (about 280 lines of source and 300 of tests):
  - `packages/domain/src/context/{types,bounds,defaults,resolve,diff,index}.ts`, `src/dates.ts`, `src/index.ts`.
  - Tests: `src/context/{resolve.property,diff,defaults}.test.ts`, `src/dates.test.ts` and `test/arbitraries/context.ts` (synthetic ids `m-a` and `m-b`, synthetic labels).
  - Docs: `docs/domain-model.md` (the HouseholdContext shared/private note), `docs/backlog.md`, `docs/progress.md`.

### Decided for 029a (validation + ops, pure, not critical; deps 029)
- `validateHouseholdContext(doc, memberIds)` and `validatePersonContext(doc)` return `{ ok, errors: Issue[] }`. Issue codes: `badDate`, `outOfBounds`, `badStep`, `notFinite`, `badShape`, `unknownMember`, `unknownEquipment`, `duplicateId`, `duplicateEntry` (the same member, date and meal twice), `rangeOrder`, `rangeTooLong`, `lunchboxNotLunch`, `emptyBatchDays`, `needsFreezer` (`useFreezer` without `freezer` equipment), `tooMany`, `blank`, `tooLong`, `badId`. Issues carry only the code, the path and numeric params, never label text.
- `applyHouseholdOps(doc, ops, { memberIds, newId })` and `applyPersonOps(doc, ops, { newId })` return `Result<doc>`. All ops set or remove a value:
  - household ops: `setEquipment`, `setRhythm`, `setCooking`, `setPattern`, `setAttendance {memberId, from, to?, meals, value | null}` (a range expands to overrides, and `null` clears them), `setBusy {memberId, date, minutes | null}`, `putMode`, `removeMode`, `putEvent` and `removeEvent`;
  - person ops: `putPrivateMode` and `removePrivateMode`.

  `pruneContext(doc, today)` drops entries that ended more than 14 days ago. `sanitizeHouseholdContext(doc, memberIds)` drops unknown members and adds a default pattern for any new member.
- Property tests: the valid arbitrary validates; single-fault injection yields the expected code and path; valid ops keep the document valid, and an invalid op returns an error with the document unchanged; every op is idempotent; ops on different keys commute (this makes 029b's server-side retry safe); `setAttendance` followed by `resolveWeek` yields that value with source `override`.

### Decided for 029b (persistence + API, critical; deps 029a, 012)
- **Migration** (create-only, through 010's lint):
  - `household_context` (`household` scope): `household_id uuid NOT NULL UNIQUE FK → household ON DELETE CASCADE`, `doc jsonb NOT NULL`, `rev integer NOT NULL DEFAULT 0`, timestamps.
  - `person_context` (`person` scope): `person_id` `UNIQUE` with `CASCADE`, otherwise the same columns.
  - Both are added to `TABLE_SCOPE` and `ROW_ARBITRARIES`, so 012's P7 covers them. All access goes through `sdb.shared` and `sdb.own`.
- **Routes** (session, `requireScope`, the 011a same-origin guard on POST, `cache-control: no-store`):
  - `GET /api/household/context?start=YYYY-MM-DD` returns `{ context, week }`. `week` is `resolveWeek` with `own` = the caller's private document, and `start` defaults to today's Monday in Europe/Lisbon.
  - `POST /api/household/context/ops { ops }` (at most 50 ops) returns `{ context }`.
  - `GET /api/me/context` and `POST /api/me/context/ops` work on the caller's private document.
  - A missing row reads as the defaults and is inserted on the first write.
  - Writes run read, then `apply`, `prune` and `validate`, then a compare-and-swap update on `rev`. On a conflict or a `23505` race, the server reapplies up to 3 times and then returns 409 `{ code: "CONTEXT_CONFLICT" }`. This is last write wins per op, in the spirit of ADR-007.
  - Invalid input returns 400 `{ code: "CONTEXT_INVALID", issues }`. A `memberId` from another household gets the same `unknownMember` as a random id, so there is no oracle.
- **Privacy contract tests** (seedHouseholds H1 = A and B, H2 = C):
  - A and B read and write the same household context; C sees none of it.
  - After A writes `sick` and `freeMeal`, every B response is byte-identical to the same response before A's writes.
  - No response, log line or error body contains another member's private mode ids or dates.

### Decided for 029c (screens, not critical; deps 029b, 012c)
- **Screen** Eu → "Rotina da casa" (`/eu/rotina`), with these sections:
  - "Equipamento" (toggle chips: Forno, Micro-ondas, Air fryer, Bimby, Panela de pressão, Slow cooker, Liquidificadora, Grelhador, Congelador);
  - "Ritmo de cozinha" (Cozinhar todas as refeições / Cozinhar uma vez, comer duas / Cozinhar a cada poucos dias / Cozinhar em lote, plus the batch days);
  - "Quem cozinha" (a list of days, not a table at 360 px: cook select plus a minutes stepper);
  - "Presenças habituais" (per member, Casa / Fora / Marmita radio chips);
  - "Esta semana" (one-off attendance and "Pouco tempo" busy days);
  - "Eventos que se repetem";
  - "Férias e ausências".

  The shared sections carry the line "A casa toda vê e pode alterar isto."
- **"Só para ti"** has "Doente" (a date range) and the line "Só tu vês isto." Turning it on shows a pre-ticked checkbox, "Marcar também que fico em casa e não cozinho (a outra pessoa vê só isso, sem o motivo)". That checkbox writes separate shared attendance overrides and busy entries with 0 minutes. `freeMeal` has no control here: 031 adds it for profiles with rules, so the partner sees no diet jargon (safety 8).
- All copy is in `pt-PT.ts` under `context.*`, and the issue codes map to neutral messages. Radio groups have labels such as "Almoço de segunda, {nome}". Targets are at least 44 px, the screen works at 360 px and axe is clean. Loading, empty, error and offline states are covered. e2e with two contexts: B's weekday-lunch "Marmita" shows up in A's view; A's "Doente" never shows up for B.

## Test plan
- **Property tests** (fast-check, seeded, at least 200 runs, arbitraries over 1–2 members, valid documents near the caps, random start dates across leap years):
  - R1: the AC3 shape and partition hold.
  - R2 privacy: `days` does not depend on `own` or `viewerId`. The private dates of `own` appear only in `own`.
  - R3 precedence: an override always wins. `away` puts everyone without an override `out`. Without an override, `holiday` never yields `lunchbox`.
  - R4 cook: the cook is a diner or `null`. `minutes` is at most the capacity and at most the cook's cap. `cook === null` implies `minutes === 0`. An available preferred cook is chosen.
  - R5 monotonicity: adding a busy entry never raises `minutes` above the capacity, and never increases the busy member's own available minutes. It can raise a cell's `minutes` when it moves the cook away from a preferred cook (AC6: an available preferred cook wins even with fewer minutes, so a 0-minute busy entry for them hands the cook role to a diner with more minutes). When the cook is unchanged, `minutes` never increases. Adding an `out` override never adds a diner.
  - R6 recurrence against a brute-force day-by-day model.
  - R7 purity and determinism on deep-frozen inputs.
  - D1 and D2: `diffWeeks(a, a)` is empty. The diff is empty if and only if the `days` are equal on the compared fields, and every reported kind really differs.
  - Dates: `weekdayOf(addDays(d, 7)) === weekdayOf(d)`, `daysBetween(d, addDays(d, n)) === n`, and `addDays` round-trips.
- **Example tests**: the defaults; a lunch box on a holiday; an every-2-weeks event across a year boundary; both members busy at 0 minutes (`cook: null`, `quick: true`); a tie broken by `memberIds` order; `isIsoDate` edge cases.
- **Contract / E2E**: none here (029b, 029c). Domain coverage stays at 90% or more (target 100% for `context/`).

## Out of scope
Validation and ops (029a), DB and API (029b), UI (029c), guests per meal (036, which adds `guests` to `MealContext`), lunch-box and batch scheduling and leftover food-safety limits (032), suggestion cards (038), Semana attendance chips (033), `plan.set_attendance` (035), athlete schedules (v1.5), breakfast and snack attendance.

## Risks / notes
- **One document vs tables**: the data is small (capped), is always read whole by the planner and is written rarely. The jsonb document keeps 029b to two tables. If 038 or reminders (053) need per-date SQL queries, a later expand-only migration can add tables (ADR-016).
- **Either member edits the other's attendance**: this is intended (scenario 4). There is no audit trail in v1, and 038 shows what changed.
- **Sick effects are opt-in**: the shared plan ignores private modes by design (R2). Shared logistics change only through the explicit checkbox (029c).
- Fixtures are synthetic. Never read `data/`.
