---
id: 029a
slug: household-context-ops
milestone: M2
critical: false        # pure domain write side; the shared/private storage boundary is enforced by 029b (critical)
deps: [029]
blocked_on: ""
---

# 029a — Household context: validation and pure write ops

## Goal
029 resolves a week from a `HouseholdContext`; nothing yet produces a trusted one. 029b (persistence/API), 029c ("Rotina da casa") and 035 (`plan.set_attendance`) all need one pure write path: validate an untrusted jsonb document against `CONTEXT_BOUNDS`, apply small set/remove ops (idempotent and commuting, so 029b's CAS retry is safe), prune stale entries and adapt to membership changes. Design settled in spec 029 ("Decided for 029a") and ADR-016; this spec only makes it implementable. Pure domain: no DB, API or UI.

## Acceptance criteria
- [ ] AC1 Shared types. `src/result.ts` exports `Issue<C extends string = string> { code: C; path: string; params?: Record<string, number> }` and `Result<T, E = string, C extends string = string> = { ok: true; value: T } | { ok: false; error: E; issues?: readonly Issue<C>[] }` (020's shape, made generic over the code; ADR-017). Re-exported from `src/index.ts`. All fields `readonly`.
- [ ] AC2 Codes. `CONTEXT_ISSUE_CODES` (a `const` tuple) is exactly the 18 codes of spec 029: `badDate, outOfBounds, badStep, notFinite, badShape, unknownMember, unknownEquipment, duplicateId, duplicateEntry, rangeOrder, rangeTooLong, lunchboxNotLunch, emptyBatchDays, needsFreezer, tooMany, blank, tooLong, badId`. `ContextIssue = Issue<ContextIssueCode>`. Params: `outOfBounds {min,max}`, `badStep {step}`, `tooMany`/`tooLong`/`rangeTooLong {max}`; others none.
- [ ] AC3 Validate household. Given any `doc: unknown` and `memberIds`, When `validateHouseholdContext(doc, memberIds)` runs, Then it returns `{ ok, errors }` with all issues in document order (deterministic; a list over its cap reports only `tooMany` and is not validated item by item, and the report is truncated to 100 issues, the last being `tooMany` at path `''`), `ok === (errors.length === 0)`, and never throws (any JSON value, deep-frozen). Rules (paths like `events[2].minutes`, `cooking[3].dinner.cook`, `pattern.<memberId>[1].lunch`):
  - shape: `v === 1`; exact key sets (an unknown key, e.g. a `reason` on a busy entry, is `badShape`); `cooking` and each `pattern` row have 7 entries with `lunch` and `dinner`; `pattern` has exactly one row per member (extra key: `unknownMember`; missing: `badShape`).
  - numbers: non-number `badShape`; NaN/±Infinity `notFinite`; minutes 0–240 `outOfBounds`, multiple of 5 `badStep`; `fridgeDays` integer 1–4; weekdays integer 0–6; `every ∈ {1,2}` (`outOfBounds`).
  - dates: `isIsoDate` else `badDate`; `from ≤ to` and `anchor ≤ until` else `rangeOrder`; mode ranges span ≤ 62 days inclusive (`daysBetween(from,to) ≤ 61`) else `rangeTooLong`. Event `until` has no span cap.
  - members: every `memberId`, event member and non-`'either'` cook ∈ `memberIds`, else `unknownMember` (a foreign household's id and a random id yield deep-equal issues: no oracle). Event `members` non-empty and distinct.
  - `equipment` ⊆ `EQUIPMENT` (`unknownEquipment`), distinct; `useFreezer` without `'freezer'` → `needsFreezer`.
  - rhythm: `batchDays` distinct, ≤ 3 (`tooMany`); `kind === 'batch'` with none → `emptyBatchDays`.
  - `lunchbox` in a dinner pattern/override → `lunchboxNotLunch`.
  - events: label trimmed and 1–60 chars (`blank` / `tooLong`; untrimmed → `badShape`); labels are plain text: any Unicode Cc, Cf, Zl or Zp character is `badShape` (controls, bidi marks, zero-width chars incl. ZWJ so ZWJ emoji sequences are rejected, BOM, tag chars, line/paragraph separators) as are lone surrogates; accents and single emoji are fine; `effect: 'busy'` requires `minutes`, `effect: 'out'` forbids it (`badShape`).
  - ids match `/^[A-Za-z0-9_-]{1,64}$/` (`badId`); unique across `modes` and across `events` (`duplicateId`); a second attendance for (member, date, meal) or busy for (member, date) → `duplicateEntry`.
  - caps (`tooMany`, path = the list): 400 overrides, 200 busy, 30 events, 20 modes.
  - a mode with `kind` other than `holiday`/`away` (e.g. `sick`, `freeMeal`) → `badShape`: private modes can never be stored in the shared document.
- [ ] AC4 Validate person. `validatePersonContext(doc)` applies the same rules to `{ v: 1, modes }`: `sick {id, from, to}` (order, ≤ 62 days) and `freeMeal {id, date, meal}`; unique ids; one `freeMeal` per (date, meal) (`duplicateEntry`); ≤ 60 modes; `holiday`/`away` here → `badShape`.
- [ ] AC5 Apply household ops. A batch of more than `maxOps` (50) ops is rejected with `tooMany` at path `ops` before any payload check; the cap bounds `setAttendance` expansion (50 ops x 62 days x 2 meals). A create-form `putMode`/`putEvent`/`putPrivateMode` (no `id`) calls `newId()`: a malformed id is `badId` and an id already in use is `duplicateId`, both at `ops[i].id`; it never overwrites an entry. Event labels containing control, bidi or lone-surrogate characters are `badShape`. `applyHouseholdOps(doc, ops, { memberIds, newId })` returns `Result<HouseholdContext, 'invalid', ContextIssueCode>`. Ops (discriminant `op`; payload rules as AC3; op issues have paths `ops[i].<field>`):
  - `setEquipment {item, enabled}`; `setRhythm {rhythm}` (whole object); `setCooking {weekday, meal, capacity}`; `setPattern {memberId, weekday, meal, value}`;
  - `setAttendance {memberId, from, to?, meals, value | null}`: expands to one override per (date ∈ from..to, meal ∈ meals), replacing any existing one; `null` removes them. `meals` non-empty, distinct; range ≤ 62 days; `lunchbox` with `dinner` in `meals` → `lunchboxNotLunch`;
  - `setBusy {memberId, date, minutes | null}`: sets or removes the single busy entry for (member, date);
  - `putMode {mode}` / `putEvent {event}`: upsert by `id`; without `id`, inserts with `newId()`. Labels are trimmed before storing. `removeMode {id}` / `removeEvent {id}`: an absent id is a no-op.
  - Atomic: Given a valid `doc`, When every op passes its payload checks (which depend only on the op and `memberIds`), Then ops apply in order and the result is validated with AC3; any issue (op-level or on the result, e.g. `tooMany`, `needsFreezer`) returns `{ ok: false, error: 'invalid', issues }` and no document. An invalid input `doc` returns its AC3 issues. Inputs are never mutated.
  - Canonical output: equipment in `EQUIPMENT` order; `batchDays` ascending; attendance by (date, lunch<dinner, memberId); busy by (date, memberId); modes and events by id (code-unit order, not `localeCompare`).
- [ ] AC6 Apply person ops. `applyPersonOps(doc, ops, { newId })`: `putPrivateMode {mode}` (upsert, as `putMode`) and `removePrivateMode {id}`, same atomicity/canonical rules, validated with AC4. A household op kind here, or a person op kind in `applyHouseholdOps`, → `badShape` at `ops[i].op`.
- [ ] AC7 Idempotence. For every op `o` carrying an id (or no id at all), `apply(apply(d,[o]),[o])` deep-equals `apply(d,[o])`. For a create-form put, re-applying it with the id it was given is a no-op.
- [ ] AC8 Commutation. Ops on different keys commute (deep-equal results, same `ok`): keys are equipment item; rhythm; (weekday, meal) cooking cell; (member, weekday, meal) pattern cell; (member, date, meal) attendance cells; (member, date) busy; mode id; event id; private mode id.
- [ ] AC9 Round-trip with 029. After a successful `setAttendance {m, from, to, meals, value}`, `resolveWeek` reports `{ value, source: 'override' }` for m at every covered cell in the week. After `setBusy {m, d, minutes}`, m's available minutes on d are ≤ `minutes`.
- [ ] AC10 Prune. `pruneContext(doc, today)` (household or person document, same type out) drops attendance/busy with `date`, modes with `to`, events with `until` and `freeMeal` with `date` more than `CONTEXT_BOUNDS.pruneAfterDays` (14) days before `today` (`daysBetween(end, today) > 14`). An entry ending exactly 14 days ago stays. Pruning a valid doc keeps it valid and is idempotent.
- [ ] AC11 Sanitize. `sanitizeHouseholdContext(doc, memberIds)` (input already shape-valid) drops attendance/busy/pattern rows of non-members, removes non-members from events and drops events left with no members, resets a non-member cook to `'either'`, drops unknown equipment, and adds a default all-`home` pattern (from `defaultHouseholdContext`) for each new member. The result validates for those `memberIds` if the input validated for any membership.
- [ ] Privacy: issues carry only code, path and numeric params, never label text or dates (P5). Private modes have no household op and are rejected by the household validator (AC3, AC6), so they can never reach the shared document or `days` (P6). Member ids in paths are only those already in the shared document.
- [ ] pt-PT copy / a11y: N/A (no UI). 029c maps every `CONTEXT_ISSUE_CODES` entry to a neutral pt-PT message; the exported tuple lets it check catalog completeness at type level.
- [ ] Token budget (if MCP): N/A (no MCP change). 035 reuses `setAttendance` as is.

## Design
- **Domain (pure)**, `packages/domain/src/`:
  - `result.ts` (new, ~15 lines): `Issue`, `Result` (AC1). No helpers beyond what the ops need.
  - `context/bounds.ts`: add `id: { max: 64 }`, `pruneAfterDays: 14` and `maxOps: 50` to `CONTEXT_BOUNDS`. Nothing else changes.
  - `context/validate.ts` (~150): `CONTEXT_ISSUE_CODES`, `ContextIssueCode`, `ContextIssue`, `validateHouseholdContext`, `validatePersonContext`. Small internal checkers (`checkMinutes`, `checkDate`, `checkRange`, `checkLabel`, `checkId`, `checkMember`) take `(value, path, issues)` and are reused by `ops.ts` for payloads, so op and document rules cannot drift.
  - `context/ops.ts` (~130): `HouseholdOp`, `PersonOp` unions (typed for 029b/035 callers, still checked at runtime because 029b passes parsed JSON), `applyHouseholdOps`, `applyPersonOps`, internal `canonical()`.
  - `context/maintain.ts` (~45): `pruneContext` (overloaded for both docs), `sanitizeHouseholdContext`.
  - `context/index.ts` and `src/index.ts`: re-export.
- **API / MCP / DB / UI**: none (029b, 035, 029c). 029b keeps its settled sequence (read → sanitize → apply → prune → validate → CAS). Since caps are checked inside `apply`, 029b may also prune the read doc before applying so caps count live entries; prune is idempotent, so this changes no outcome.
- **ADR-017** (recorded with this spec): shared `Issue`/`Result` in `src/result.ts`, generic over the issue code.
- **Spec 020 reconciliation**: 020 is not built. When it lands it imports `Issue`/`Result` from `src/result.ts` instead of creating them, defines its own `PlanIssueCode` and uses `Issue<PlanIssueCode>`; `Result<T, VersionError>` compiles unchanged thanks to the defaults. The overlapping codes (`badDate`, `outOfBounds`, `badStep`, `notFinite`, `badShape`, `tooMany`, `tooLong`, `blank`) keep the same meaning and param names, so 023 and 029c can share their pt-PT messages. If 020 needs warnings, they live in its `ValidationResult`, not in `result.ts`.
- **Files** (~340 source + ~270 tests ≈ 610 lines): the sources above; tests `src/context/{validate,maintain}.test.ts`, `src/context/ops.property.test.ts`; `test/arbitraries/context.ts` (+ `validHouseholdArb(memberIds, { nearCaps? })`, `validPersonArb`, `householdOpArb(memberIds)`, `personOpArb`). The existing `householdArb` stays for 029's tests (it can produce invalid docs on purpose). Docs: `docs/domain-model.md` (one line on ops/validation), `docs/backlog.md`, `docs/progress.md`.

## Test plan
- **Property tests** (fast-check, fixed seed, ≥ 200 runs, members `m-a`/`m-b`, synthetic labels only):
  - V1: `validHouseholdArb` and `validPersonArb` (including near-cap sizes and leap-year dates) validate.
  - V2 single-fault injection: a table of ~25 mutators (one per code and path class, e.g. minutes 7 → `badStep`, `NaN` → `notFinite`, `2027-02-29` → `badDate`, `sick` mode in household → `badShape`, 401 overrides → `tooMany`) applied to a valid doc yields exactly that one issue with the expected code and path.
  - V3: never throws on `fc.anything()` and on deep-frozen inputs; same input gives deep-equal output.
  - O1: valid doc + `householdOpArb` ops below the caps → `ok`, and the result validates and is canonical.
  - O2: an op with one injected fault → `ok: false`, issue path starts `ops[i]`, input deep-equal to a pre-call snapshot (frozen).
  - O3 idempotence (AC7), O4 commutation of op pairs on different keys (AC8), O5 round-trip with `resolveWeek` (AC9).
  - P5 no leak: every label gets a `"§"` prefix; `JSON.stringify(issues)` of any failing validate/apply contains no `"§"`.
  - P6 privacy: for any `validPersonArb` doc and `personOpArb` ops, `resolveWeek(...).days` is deep-equal with `own` = the applied person doc and with `own` absent; `applyHouseholdOps` rejects every `PersonOp`.
  - M1 prune (AC10: boundary at 14/15 days, validity, idempotence); M2 sanitize (AC11: validates for the new `memberIds`, adding then removing `m-b` round-trips to the 1-member doc's shared fields).
- **Example tests**: `setAttendance` over a 3-day range then `null` on the middle day; `putEvent` without id uses `newId`; `removeMode` on a missing id; `setEquipment freezer false` with `useFreezer: true` → `needsFreezer`; 63-day mode → `rangeTooLong`.
- **Contract / E2E**: none (029b, 029c). Domain coverage stays ≥ 90% (target 100% for `context/`); purity lint stays green (`newId` and `today` are injected).

## Out of scope
DB, routes, CAS loop and privacy contract tests (029b); screens and pt-PT messages (029c); `plan.set_attendance` (035); guests (036); suggestion cards (038); any change to `resolveWeek`/`diffWeeks` semantics.

## Risks / notes
- Upsert-by-id means a concurrent remove and edit of the same mode/event resolves to the last write (ADR-016, last-write-wins per op).
- Create-form puts are not idempotent by nature (two submits create two entries); 029b assigns no ids itself, and 029c disables the button while saving.
- Size is at the ~600-line limit; if it overshoots, move `maintain.ts` and its tests to a follow-up item rather than trimming tests.
- Fixtures are synthetic. Never read `data/`.
