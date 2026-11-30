---
id: 029b
slug: household-context-api
milestone: M2
critical: true         # new person-scoped table; enforces the shared/private split between household members (safety 10)
deps: [029a, 012]
blocked_on: ""
---

# 029b — Household context: persistence and API

## Goal
029/029a give a pure, validated context model; nothing stores it yet. The planner (030), Semana (033), `plan.set_attendance` (035), suggestions (038), training days (039) and the "Rotina da casa" screen (029c) all need one trusted read/write path: the shared household document both members edit (office days with a lunch box, a regular weekly meal out with family, one-off dinners out or delivery nights) and each person's private document (`sick`, `freeMeal`). This item adds the two jsonb tables, a compare-and-swap write loop and four routes, and proves by contract tests that private modes never change anything the partner receives. Design settled in spec 029 ("Decided for 029b"), ADR-016 and ADR-017. API only; screens are 029c.

## Acceptance criteria
Assumptions: 011a's `requireSession` and same-origin guard, and 012's `requireScope`, `sdb.shared`/`sdb.own`, `sdb.members()`, `seedHouseholds` and `onError` hardening are merged under those names. Adapt names if they differ; keep behaviour.

- [ ] AC1 Schema. `household_context (id, household_id uuid NOT NULL UNIQUE FK → household ON DELETE CASCADE, doc jsonb NOT NULL, rev integer NOT NULL DEFAULT 0, created_at, updated_at)` and `person_context` (same, keyed by `person_id uuid NOT NULL UNIQUE FK → person ON DELETE CASCADE`). Both have `CHECK (rev >= 0)` and `CHECK (jsonb_typeof(doc) = 'object')`. Given pglite, a second row for the same household/person fails with `23505`, a negative `rev` or a non-object `doc` with `23514`, and deleting A's person removes only A's `person_context`.
- [ ] AC2 Migration. One generated migration `NNNN_household_context` (next index) with only `CREATE TABLE`/`CREATE UNIQUE INDEX`/`ALTER TABLE … ADD CONSTRAINT` on the new tables: 010's `check-migrations` reports zero issues; re-running `db:generate` gives no drift.
- [ ] AC3 Registry. `TABLE_SCOPE` gains `household_context: 'household'` and `person_context: 'person'`; neither is in `SHARED_EXCLUDED`. `ROW_ARBITRARIES` gains synthetic rows for both (one per scope key, `doc` from the domain defaults), so 012's P7 covers them. `scope.test.ts` passes unchanged.
- [ ] AC4 Load (pure). Given `raw` = a stored `doc` or `null`, When `loadHouseholdContext(raw, memberIds, today)` runs, Then `null` gives `defaultHouseholdContext(memberIds)`; otherwise it validates `raw` against the membership it was written for (the keys of `raw.pattern`), then `sanitizeHouseholdContext(·, memberIds)`, then `pruneContext(·, today)`, and returns `Result<HouseholdContext, 'invalid', ContextIssueCode>`. The result always validates for `memberIds`. `loadPersonContext(raw, today)` does the same with `defaultPersonContext()`, `validatePersonContext` and `pruneContext`. Neither throws on any JSON value; both are idempotent on their own output.
- [ ] AC5 Dates (pure). `localIsoDate(epochMs, timeZone)` returns the calendar date in that zone (Intl, no clock read); `weekStart(d) = addDays(d, -weekdayOf(d))`. Lisbon cases: `2026-03-29T00:59:59Z → 2026-03-29`, `2026-06-30T23:30:00Z → 2026-07-01`, `2026-10-25T23:30:00Z → 2026-10-25`. If 013b already shipped an equivalent, reuse it instead.
- [ ] AC6 Read shared. `GET /api/household/context[?start=YYYY-MM-DD]` returns 200 `{ context, rev, week }`: `context` = AC4 load of the household row (defaults and `rev: 0` when absent; GET never writes), `week` = `resolveWeek({ household: context, memberIds, start, own: { viewerId: scope.personId, context: <caller's loaded person doc> } })`, `start` defaulting to `weekStart(today)` (AC5, Lisbon). An invalid `start` gives 400 `{ code: "CONTEXT_INVALID", issues: [{ code: "badDate", path: "start" }] }`. No row `id` or timestamp appears in any response.
- [ ] AC7 Write shared. `POST /api/household/context/ops { ops }` returns 200 `{ context, rev }`. Per attempt: read row → AC4 load → `applyHouseholdOps(doc, ops, { memberIds, newId })` → if the row exists, `sdb.shared.update('household_context', { doc, rev: rev + 1 }, rev = <read rev>)`, else `sdb.shared.insert` with `rev: 1`. Zero rows updated or a `23505` on insert is a conflict: re-read and reapply the same ops, at most `CONTEXT_WRITE_RETRIES = 3` times, then 409 `{ code: "CONTEXT_CONFLICT" }` with nothing written. Ops on different keys from two writers both survive (029a commutation; last write wins per op, ADR-016).
- [ ] AC8 Read/write private. `GET /api/me/context` returns `{ context, rev }` of the caller's `person_context` via `sdb.own` only; `POST /api/me/context/ops { ops }` runs the AC7 loop with `applyPersonOps` on `person_context`. Works identically for owner and partner (not tied to role, ADR-018).
- [ ] AC9 Errors. A body that is not a JSON object with an `ops` array gives 400 `CONTEXT_INVALID` with `[{ code: "badShape", path: "ops" }]`; domain failures give 400 `{ code: "CONTEXT_INVALID", issues }` (≤ `MAX_ISSUES`, codes/paths/numeric params only). A body over 64 KiB gives 413 `{ code: "PAYLOAD_TOO_LARGE" }` before parsing. A stored doc that fails AC4 gives 500 `{ error: "internal" }`, logs `context_doc_invalid` plus issue codes only, and is never overwritten. Extra top-level keys (`personId`, `householdId`) and query/header ids are ignored (012 AC2).
- [ ] AC10 Transport. All four routes sit behind `requireSession` + `requireScope` (401/403 as in 011a/012); POSTs behind the same-origin guard; every response has `cache-control: no-store`.
- [ ] Privacy (contract tests, `seedHouseholds`: H1 = A owner + B partner, H2 = C):
  - P1 A and B read the same `context`/`rev`; B sees A's write and vice versa. C's GET returns H2 defaults with only C's id; C's writes leave H1 rows unchanged (DB snapshot diff).
  - P2 Twin run: two fresh DBs with a fixed clock and `newId`, the same B request sequence (GETs and household ops); in run 2 A first writes `sick` and `freeMeal` via `/api/me/context/ops`. Every B response body and status is byte-identical across runs. In run 2 the `household_context` row (doc and rev) is unchanged by A's private writes.
  - P3 Person ops sent to `/api/household/context/ops` give `badShape` at `ops[i].op`; household ops sent to `/api/me/context/ops` likewise. A body with `personId: <B>` on `/api/me/context/ops` changes only A's row.
  - P4 A `memberId` of C in a household op gives issues deep-equal to those for a random uuid (`unknownMember`, no oracle).
  - P5 With every A private mode id and date unique-marked, no B response, no C response, no log line (logger spy) and no error body contains them.
  - Not subject to `visibleFacets` (012b): the household doc is logistics only; the one `diet`-facet item (`freeMeal`) lives only in `person_context`.
- [ ] pt-PT copy / a11y: N/A (no UI). Error codes `CONTEXT_INVALID`, `CONTEXT_CONFLICT`, `PAYLOAD_TOO_LARGE` and the issue codes are mapped to neutral pt-PT copy by 029c.
- [ ] Token budget: N/A (no MCP change). The store functions (Design) are what 035's `plan.set_attendance` and any 013b digest week line reuse.

## Design
- **Domain (pure)**:
  - `context/maintain.ts` (+~35 lines): `loadHouseholdContext`, `loadPersonContext` (AC4). This is the single point where a future `v: 2` document is upgraded.
  - `src/dates.ts` (+~15): `localIsoDate`, `weekStart` (AC5). Re-export from `context/index.ts`/`src/index.ts`.
- **DB** (`server/db/schema.ts`, `scope.ts`, `test/row-arbitraries.ts`): AC1–AC3. `doc` is `jsonb().$type<unknown>()`: stored docs are untrusted until AC4 validates them. `server/db/errors.ts`: `isUniqueViolation(err)` (SQLSTATE `23505`), reusing 012's SQLSTATE extraction if present.
- **Store** `server/context/store.ts` (~110, uses only `ScopedDb`, under 012's lint boundary):
  - `readHouseholdContext(sdb, today)`, `readPersonContext(sdb, today)` → `{ context, rev }`.
  - `writeHouseholdOps(sdb, ops, deps)`, `writePersonOps(sdb, ops, deps)` → `{ ok, context, rev } | { ok: false, code: 'invalid', issues } | { ok: false, code: 'conflict' }`, sharing one internal `casWrite(table, load, apply)` loop. `deps = { today, newId }`.
- **Routes** `server/routes/context.ts` (~90): the four routes, `hono/body-limit` (64 KiB), mapping store results to AC6–AC9. Wired in `server/app.ts`.
- **Injection**: reuse 012a's `createApp({ clock?: () => Date })` (add it here with the same signature if 012a has not landed) and add `newId?: () => string` (default `crypto.randomUUID`, which satisfies 029a's `badId` rule). `today = localIsoDate(clock().getTime(), 'Europe/Lisbon')`. Tests inject fixed values.
- **API contract**: as AC6–AC9. Responses are `{ context, rev[, week] }` only. Docs: a "Household context" section in `docs/domain-model.md` (storage + routes).
- **UI / MCP**: none (029c, 035).
- **Files** (~280 source + ~320 tests, generated migration/snapshot excluded): `packages/domain/src/{dates,context/maintain,context/index,index}.ts`; `apps/app/server/db/{schema,scope,errors}.ts`, `server/db/migrations/*` (generated), `server/db/test/row-arbitraries.ts`, `server/context/store.ts`, `server/routes/context.ts`, `server/app.ts`; tests listed below; `docs/domain-model.md`, `docs/progress.md`.

### Proposed ADR (for the implementer to record; next free number)
**Context documents: fail-closed load and CAS write loop.** Stored context docs are untrusted `jsonb`: every read runs the pure `load*` (validate against the membership the doc was written for, sanitize to current members, prune) before use; a doc that still fails is a 500 and is never auto-overwritten (bounds tightened later need their own doc-upgrade step in `load*`). Writes are a read–apply–CAS on `rev` with at most 3 reapplies, then 409; GET never writes. Responses carry `rev` (cheap change detection for 033/038 polling, ADR-007) but no row ids or timestamps. No new dependency (`hono/body-limit` ships with Hono).

## Test plan
- **Property tests** (domain, fast-check, seeded, ≥ 200 runs, members `m-a`/`m-b`):
  - L1: for any `validHouseholdArb([m-a])` doc, `loadHouseholdContext(doc, [m-a, m-b], today)` is ok and validates for `[m-a, m-b]`; same for `[m-a, m-b] → [m-a]`.
  - L2: `load(null)` deep-equals the defaults; L3: `load(load(x).value)` deep-equals `load(x).value`; L4: never throws on `fc.anything()` or deep-frozen input, and `ok` is false for any doc that fails validation for its own pattern keys.
  - L5: `loadPersonContext` keeps every mode ending ≤ 14 days before `today` and drops older ones.
  - D: `weekdayOf(weekStart(d)) === 0`, `0 ≤ daysBetween(weekStart(d), d) ≤ 6`; `localIsoDate` agrees with a UTC+0/UTC+1 brute-force model across 2026–2028 DST transitions.
- **DB tests** (pglite): AC1 constraints by SQLSTATE, cascade on person delete, AC2 lint and no drift, 012's P7 picking up both tables.
- **Store tests** (`server/context/store.test.ts`, pglite): a `ScopedDb` test double that performs one rival write between read and update shows retry + both ops kept; an always-interfering double gives `conflict` after exactly 4 attempts with no write; a rival first insert (`23505`) is retried as an update; a stored invalid doc gives an error and stays byte-identical.
- **Contract tests** (`server/routes/context.contract.test.ts`, `app.request()`): AC6–AC10 and P1–P5. Synthetic fixture week reflecting common household logistics: one member with `lunchbox` on three weekday lunches and `out` on one (office days), a weekly `out` recurring event at a weekend lunch for both, one-off `out` dinner overrides for both on two days (eating out or delivery), and a `holiday` mode; assert `week` shows the expected `diners`/`lunchboxes`/`out` and `source`s.
- **E2E**: none (029c).

## Out of scope
Screens and pt-PT messages (029c); MCP tools and digest lines (035, 013b); planner use of the context (030/032); suggestion cards from `diffWeeks` (038); activity log entries for context changes (046); monthly or nth-weekday recurrence; a "delivery at home" attendance value or a weekly eat-out/delivery target (planner concern, 030/037); per-date SQL tables (ADR-016 allows an expand-only follow-up).

## Risks / notes
- The CAS loop relies on 029a's idempotent, commuting ops; a same-key race is last-write-wins per op by design (ADR-016). 029c disables submit while saving, since create-form puts are not idempotent.
- A partner joining (012a) needs no migration: AC4 sanitize adds their default pattern on the next read, persisted on the next write.
- Biweekly is the longest recurrence (`every ∈ {1, 2}`); a less frequent regular meal out is entered as one-off attendance until a domain change extends `every`.
- Fixtures and labels are synthetic. Never read `data/`.
