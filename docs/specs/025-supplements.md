---
id: 025
slug: supplements
milestone: M2
critical: false        # pure domain (no IO, no nutrition math); the privacy boundary is enforced by 025f and 025h (both critical)
deps: [020]            # SlotKind/DayType from plan-rules; dates and text helpers are already in the domain
blocked_on: ""
---

# 025 — Supplements: domain model, daily log and today list (persistence, API, UI, MCP decided for 025f–025h)

The full item (model, two person tables, API, Eu + Hoje screens, MCP) is about 2,000 changed lines, so it splits like 029: **025** (this build: pure domain, ~330 src + ~330 tests, not critical), **025f** (persistence + API, critical: new person tables holding health data), **025g** (screens pt-PT, not critical), **025h** (MCP, critical: MCP write of person health data). Letters f–h because 025a–e are taken. Their designs are settled below. The caller records the split in `docs/backlog.md`.

## Goal
Each person (owner or partner, ADR-018) keeps a short list of the supplements they take: what the dietitian prescribed, what another health professional indicated, or what they take on their own. Hoje shows what is due today with a one-tap "tomei / não tomei", and Claude can log one in a sentence. Prato **records**, never recommends: it never suggests starting, stopping or changing a supplement or a dose (safety 1, 4), and items not prescribed by the dietitian are labelled neutrally and kept ready for the next appointment. Supplements are diet data: visible to the other member only if the subject shares that category (ADR-033); private by default, through 012b's projection (safety 10).

## Acceptance criteria
- [ ] AC1 Spec validation. `validateSupplementSpec(x: unknown)` is total and returns `Result<SupplementSpec, 'invalid', SupplementIssueCode>` with every issue (code, path, numeric params; never text). Shape: `{ name, dose?: { amount, unit }, timing: { at, slot? }, frequency, notes? }`. `name` 1–60 chars, `notes` ≤ 200, both single-line `isPlainText` (`badText` before `blank`/`tooLong`; the boundary trims, the validator never normalises: ADR-027). Unknown keys → one `unknownKey` per object; wrong types → `badShape`, not descended.
- [ ] AC2 Dose. `unit ∈ DOSE_UNITS = g | mg | mcg | IU | ml | capsule | tablet | sachet | scoop | drop`; `amount` finite, `> 0`, `≤ max` and a multiple of `step` from `SUPPLEMENT_BOUNDS.dose[unit]` (g 100/0.01, mg 10000/0.01, mcg 10000/0.01, IU 500000/1, ml 100/0.1, capsule/tablet/sachet/scoop 20/0.25, drop 100/1) else `outOfBounds`/`badStep`/`notFinite` with `{ min, max, step }`. These are typo nets, not dosing guidance; no warning ever comments on a dose.
- [ ] AC3 Timing and frequency. `at ∈ wakeUp | withMeal | preWorkout | postWorkout | bedtime | anytime`; `slot` is required iff `at = withMeal` and is a `SlotKind` other than pre/postWorkout (`inconsistent` otherwise). `frequency` is `{ kind: 'daily' | 'trainingDays' | 'restDays' | 'asNeeded' }` or `{ kind: 'weekdays', days }` with 1–6 distinct ascending weekdays 0–6 (`inconsistent` for 0 or 7 days, duplicates or disorder).
- [ ] AC4 List rules. `validateSupplementSet(items)` (the full own list after a write): ≤ 30 active and ≤ 200 total (`tooMany`); two active items with the same `supplementKey(name)` → `duplicateName` at the later index. `supplementKey` = 021's `normaliseName` (accents, case, punctuation folded), so "Vitamina D" and "vitamina  d" collide.
- [ ] AC5 Source. `Supplement = { id, spec, source: 'dietitian' | 'otherProfessional' | 'self', stoppedOn: IsoDate | null }`; `isPrescribed(s) = source !== 'self'`, `inPlan(s) = source === 'dietitian'`. Only the app sets `source` (025f/025h). Stopped items stay for history; `isActiveOn(s, d) = stoppedOn === null || d < stoppedOn`.
- [ ] AC6 Due. `dueOn(s, date, dayType: DayType | null)` → `'due' | 'conditional' | 'asNeeded' | 'notDue'`: inactive → `notDue`; daily → `due`; weekdays → `due` iff `weekdayOf(date)` is listed; trainingDays/restDays → `due`/`notDue` from `dayType`, or `conditional` when `dayType` is `null` (until 039 provides week-specific training days); asNeeded → `asNeeded`.
- [ ] AC7 Today list. `todayList(items, logs, date, dayType)` returns entries `{ id, name, dose, timing, source, group: 'due' | 'conditional' | 'asNeeded', status: 'taken' | 'skipped' | null }` for items not `notDue`, plus any item with a log on `date` (so a stopped or off-day item already logged still shows). Order: `TIMING_ORDER` (wakeUp, withMeal by `SLOT_ORDER`, preWorkout, postWorkout, bedtime, anytime), then `supplementKey`, then `id`. Deterministic; input unchanged.
- [ ] AC8 Log op. `logDecision(items, op, today)` with `op = { supplementId, date, status: 'taken' | 'skipped' | null }` returns `Result<{ kind: 'upsert' | 'clear', supplementId, date, status? }, 'invalid', …>`: unknown id → `unknownSupplement`; `date` not real → `badDate`, after `today` → `futureDate`, before `today − LOG_WINDOW_DAYS (7)` → `tooOld`; item stopped on or before `date` → `stopped`. One log per item per day: a new status replaces, `null` clears. No "missed" state exists: an unlogged day is just unlogged.
- [ ] AC9 Name match (for 025h). `matchByName(items, name)` returns the single active item whose key equals `supplementKey(name)`, else `null`.
- [ ] AC10 Digest. `supplementDigest(items, logs, today, dayType)` → `null` when there are no active items, else `{ due, taken, skipped }` counts over `group = 'due'` entries (brief) and `entries` with `{ name, dose, at, slot?, status, prescribed }` (full). Names are JSON string values only, never line-joined (safety 11).
- [ ] Privacy: domain types and issues carry no `personId`; a "§" marker on every string input never appears in any issue (020 P4 pattern). Person isolation itself is 025f/025h.
- [ ] Safety: no domain function returns a recommendation, a dose judgement, an adherence score or a streak (a test reads the exported names and the output keys).
- [ ] pt-PT copy / a11y: N/A here (codes only); copy decided for 025g below. Token budget: N/A here; 025h's budget is set below.

## Design
- **Domain (pure)** `packages/domain/src/supplements/`: `types.ts`, `bounds.ts` (`SUPPLEMENT_BOUNDS`, `DOSE_UNITS`, `TIMING_ORDER`, `LOG_WINDOW_DAYS`), `validate.ts` (AC1–4), `schedule.ts` (AC5–7), `log.ts` (AC8–9), `digest.ts` (AC10), `index.ts`; re-export from `src/index.ts`. Reuses `Issue`/`Result` (ADR-017), `isPlainText` (`src/text.ts`), `IsoDate`/`addDays`/`weekdayOf`, `SLOT_ORDER`/`SlotKind`/`DayType` (020) and `normaliseName` (021). No clock: `today` is injected.

### Decided for 025f (persistence + API, critical; deps 025, 012, 011a)
- **Tables** (create-only migration `NNNN_supplements`, both `person` in `TABLE_SCOPE`, `ON DELETE CASCADE`, `ROW_ARBITRARIES` entries so 012's P7 covers them):
  - `supplement (id, person_id, spec jsonb NOT NULL CHECK object, name_key text NOT NULL, source text NOT NULL CHECK IN ('dietitian','otherProfessional','self'), stopped_on date NULL, timestamps)`, `UNIQUE (id, person_id)`, partial unique `(person_id, name_key) WHERE stopped_on IS NULL`. `spec` is written only after AC1 and re-validated on read (a stored spec that fails is a 500 that logs codes only, never overwritten).
  - `supplement_log (id, person_id, supplement_id, taken_on date NOT NULL, status text CHECK IN ('taken','skipped'), source text CHECK IN ('app','claude'), timestamps)`, `UNIQUE (supplement_id, taken_on)`, composite FK `(supplement_id, person_id) → supplement (id, person_id) ON DELETE CASCADE`, so a log can never point at another person's item even if an id is forged.
- **Routes** (`/api/me/supplements*`, `requireSession` + `requireScope`, `sdb.own` only, same-origin guard on writes, `no-store`, 16 KiB body limit, today = `localIsoDate(now, 'Europe/Lisbon')` from 029b/013b):
  - `GET /api/me/supplements` → `{ items: [{ id, …spec, source, prescribed, stoppedOn }] }` (active first).
  - `POST /api/me/supplements { spec, source }` → 201 item; `PUT /api/me/supplements/:id { spec, source, stoppedOn }` → 200; `DELETE /api/me/supplements/:id` → 204 always (cascades its logs; person's own deletion, safety 13).
  - `GET /api/me/supplements/today?date=` → `{ date, dayType: null, entries }` (AC7; `date` within the AC8 window).
  - `PUT /api/me/supplements/:id/log/:date { status }` → 200, `DELETE` same path → 204 (AC8; source `app`).
  - Errors: 400 `{ code: 'SUPPLEMENT_INVALID', issues }` (AC1–4, AC8), 404 `{ code: 'NOT_FOUND' }` byte-identical for an unknown id and another person's id; a `23505` on `name_key` maps to `duplicateName`. Logs: route + status only, never names or doses.
- **Privacy tests** (`seedHouseholds`: H1 = A, B; H2 = C): A's writes appear in no C response, and are visible to the other member only if the subject shares that category (ADR-033); private by default (012b's projection), so with A's switches off they appear in no B response; twin run with and without A's data gives byte-identical B responses; A's supplement id used by B on every route gives the same 404 as a random uuid; forged `personId` in body/query/header is ignored; a log spy never sees a name; deleting A cascades only A's rows.

### Decided for 025g (screens pt-PT, not critical; deps 025f, 002a, 011b)
- **Eu → Suplementos** (`/eu/suplementos`): active list by `TIMING_ORDER` (name, dose, timing, frequency, source badge), a section **"Fora do plano da nutricionista"** for `source ≠ dietitian` with the line "Para falar na próxima consulta.", "Parados" collapsed; add/edit form (Nome, Dose + unidade, Quando, Refeição, Frequência with weekday chips, **"Quem indicou?"**: Nutricionista / Outro profissional de saúde / Por iniciativa própria, Notas), Parar / Retomar / Apagar (confirm). Fixed line: "O Prato não recomenda suplementos nem doses. Regista o que a nutricionista receitou ou o que já tomas." Empty state invites recording, never suggests products.
- **Hoje → "Suplementos"** card (mounted on today's Hoje now; 034 keeps it): shown only when `todayList` is non-empty; rows with name, dose and timing; two toggles "Tomei" / "Não tomei" (`aria-pressed`, tapping the pressed one clears); "Em dias de treino/descanso" header for `conditional`, "Quando necessário" collapsed. Badges: "Nutricionista", "Outro profissional", "Não prescrito" in neutral styling. No percentages, streaks or red states (safety 6–7). Offline: toggles disabled with the offline banner.
- 44 px, 360 px, axe; every string in `pt-PT.ts` (`supplements.*`, unit and timing labels). e2e: add → appears on Hoje → Tomei → reload shows it → clear; second context: the partner gets 404 on A's ids and sees no card and no list, as supplements are visible to the other member only if the subject shares that category (ADR-033); private by default (012b's projection).

### Decided for 025h (MCP, critical; deps 025f, 013b)
- **Fold into `log`** (already in `docs/mcp-tools.md`): 025h creates the `log` tool with `action: 'supplement'` only; 050 adds `meal`. Input (strict): `{ action, name (≤ 60), status?: 'taken' | 'skipped' | 'clear' (default taken), date? (default today, AC8 window), create?: boolean, dose?: { amount, unit } }`. Flow: `matchByName` → log via 025f's store with source `claude`. No match: `isError` `{ ok: false, error: 'unknownSupplement', known: [active names] }`; with `create: true` it adds `{ name, dose?, timing: anytime, frequency: asNeeded }` as `source: 'self'` (shown as "não prescrito"), then logs. Claude can never set `source`, timing, frequency, stop, edit or delete (app only). Response: `{ ok, date, item: { name, prescribed, created }, today: { due, taken, skipped } }`.
- Description (≤ 70 words): "Log a supplement the signed-in user took or skipped. Logs by name; an unknown name returns the user's list; create=true adds it as not prescribed only after the user confirms. Records only: never suggest starting, stopping or changing a supplement or dose."
- **`context`**: brief gains `supplements: { due, taken, skipped } | null` (≈ 15 tokens, AC10); full adds today's `entries`.
- **Budget**: `log` definition ≤ 280 tokens (amended 2026-12-11: the specified input costs ~270 with the SDK `$schema`; ADR-088); brief samples ≤ 800 tokens for a logged call, a `create` call and `unknownSupplement` with 30 × 60-char names; `context` brief stays ≤ 500.
- **Privacy**: B's `log` with A's item name gets `unknownSupplement` with B's own (empty) list; B's `context` has `supplements: null`; snapshot diffs show no write outside the caller; MCP logs stay 013b's `{ evt, rpc, tool, status, ms }`.

## Test plan
- **Property tests** (fast-check, seeded, ≥ 200 runs, `test/arbitraries/supplements.ts`): S1 every valid arbitrary validates, single-fault injection gives exactly that code + path; S2 validators and `todayList` are total on any JSON, deterministic, never mutate deep-frozen input; S3 `todayList` contains every `due` active item exactly once and nothing `notDue` without a log; order is a total order (shuffling inputs gives the same output); S4 `logDecision` then apply then `todayList` shows that status, `null` clears, applying twice equals once; S5 `conditional` iff dayType `null` and frequency training/rest; with a dayType it partitions into `due`/`notDue`; S6 `supplementKey` is idempotent and collisions give `duplicateName`; S7 "§" marker never in issues.
- **Example tests**: each unit's bound and step, `withMeal` without slot, weekdays `[0..6]`, stopped boundary (`date = stoppedOn` is inactive), window edges (today − 7 ok, − 8 `tooOld`), the AC10 `null`, the Safety export-name test.
- **Contract / E2E**: none in 025 (025f–025h). Coverage of `supplements/` 100%.

## Out of scope
DB, API, UI, MCP (025f–h); push reminders (053); dietitian report (v1.5) beyond the "Fora do plano" list; nutrients or kcal from supplements (protein powder that the plan lists as an exchange is logged as a meal, 050); supplements inside PlanRules or the 022 import; interaction or dose checks; log history views and export (066 includes both tables).

## Risks / notes
- **Not medical advice**: reviewers check that no copy, tool description or response suggests a supplement or a dose, and that bounds errors read as "valor fora do intervalo aceite", never as a health claim.
- **Training-day items** stay `conditional` until 039 passes a day type; that is neutral, since unlogged is never "missed".
- **Name collisions** via the partial unique index make MCP `create` race-safe (a `23505` re-reads and matches).
- Fixtures are synthetic (made-up names such as "Suplemento A"). Never read `data/`.

## Proposed ADR — Supplements: own list, source label, records only
- **Decision**: supplements are a per-person list separate from PlanRules, each with `source` dietitian / otherProfessional / self (only "self" reads "não prescrito"; anything not from the dietitian is listed "fora do plano" for the next appointment). One log per item per day (taken/skipped/none), editable 7 days back. Training/rest-day items are `conditional` until 039. Tables `supplement` (jsonb spec + `name_key`, partial unique on active names) and `supplement_log` (composite FK to the same person). MCP folds into `log` (`supplement` action); Claude logs and may add a not-prescribed item only with `create: true`; source and schedule are app-only.
- **Why**: supplements change between appointments independently of plan versions; app-only source marking mirrors 022/023 (activation) and 025b3 (review); the composite FK makes cross-person logs structurally impossible.
- **Alternatives**: supplements inside `PlanRulesContent` (reopens 020's validator and 022's shape, and ties a vitamin change to a new plan version); a separate `supplements` MCP tool (≈ 200 more definition tokens); auto-create on any unknown name (typos create junk items).

## Owner questions (defaults applied unless the owner objects)
1. Keep supplements outside the dietitian plan versions? **Default: yes**, separate list; the plan import may propose them later.
2. Can Claude mark a supplement as prescribed? **Default: no**, only in the app.
3. Can Claude add a new supplement? **Default: yes**, only with `create: true` after the user confirms, as "não prescrito", "quando necessário".
4. A third source "outro profissional de saúde" (e.g. a doctor's iron)? **Default: yes**, so it is not mislabelled "não prescrito".
5. How far back can a log be edited? **Default: 7 days.**

## Owner decisions (2026-11-30, issue #35, ADR-039)
- **Q1–Q5:** defaults.
- **Owner note: nudge to check non-prescribed supplements.** Any supplement whose source is "self" (não prescrito), or that the dietitian's active plan doesn't include, shows a neutral, non-judgemental note: "Não consta do plano da tua nutricionista. Pode valer a pena confirmar com ela." This appears in Eu → Suplementos (025g) and once when the supplement is added via Claude (025h).
  - Prato never judges whether a supplement is appropriate, never says to stop or start one, and gives no dosing advice (not medical advice).
  - The 025c shareable summary lists these supplements (names and timing only) under neutral questions for the dietitian, e.g. "Suplementos fora do plano: <nome> (<frequência>). Faz sentido manter?". The person can remove them from the summary before sharing.
- **Refinement (owner, same day): category-based warnings.** Beyond the gentle "não consta do plano" note, Prato may **warn** that a supplement *type* generally needs professional review. It never judges the individual case and never says to stop, start or dose.
  - **Review categories:** a curated, versioned, sourced content file (e.g. `content/supplements/review-categories.json`) with pt-PT names and aliases. Initial categories: iron; high-dose vitamins A, D, E and K; high-dose minerals (zinc, selenium, magnesium above typical doses); stimulants and caffeinated pre-workouts; "fat burners" and weight-loss products; pro-hormones, testosterone boosters and hormone-related products; herbal products with known interaction concerns (e.g. St John's wort). A matched supplement shows: "Este tipo de suplemento deve ser revisto por um profissional de saúde, mesmo que te pareça adequado."
  - **Conflicts with known person data:** matches against that person's intolerances and allergies (e.g. a supplement containing an allergen or tolerance-limited ingredient, or a stimulant on a late training day once 039 exists) show a specific neutral note.
  - These notes appear in Eu → Suplementos, when Claude adds the supplement (025h), and in the 025c summary questions. Matching is pure domain with tests, and it never blocks saving.
