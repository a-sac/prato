---
id: 012b
slug: visibility-prefs
milestone: M1
critical: true         # privacy boundary between household members (meal facets + opt-in diet categories, ADR-033); migration on `person`
deps: [012]
blocked_on: ""
---

# 012b — Sharing prefs, `visibleFacets` and household rename

## Goal
Scoping (012) decides which rows a member can reach. This item decides, in one pure function, which facets of data *about one person* the other member may see. Two owner decisions apply. ADR-020: personal meal names and portions are shared unless the subject switches them off. ADR-033 (supersedes ADR-020's "diet never shareable"): diet data is private by default, and its owner may share it per category through six switches, all off by default: plan, goals, logs and compliance, measurements (off, trend only or full), supplements and training. The item adds the eight per-person prefs, the endpoint that changes them and the owner-only household rename. It also fixes the contract that every consumer and every MCP tool must follow and that 044 audits. A leak is any exposure the subject did not choose. Screens are 012c; the cross-person read capability is 012d (designed below).

## Acceptance criteria
Assumptions: 011a supplies `requireSession`, the same-origin guard for mutating `/api/*` and the `{ code }` error style. 012 supplies `requireScope`, `c.var.sdb`, `members()`/`household()` and the household-name rules from its AC8. If the names differ, keep the behaviour.

- [ ] AC1 Prefs and facets (pure). `packages/domain/src/household/visibility.ts` exports these:
  - `DIET_CATEGORIES = ['plan', 'goals', 'logs', 'measurements', 'supplements', 'training'] as const` (the six ADR-033 switches) and `DietCategory`.
  - `MEASUREMENT_LEVELS = ['off', 'trend', 'full'] as const` and `toMeasurementLevel(raw: unknown)`, which returns `'off'` for anything that is not exactly `'trend'` or `'full'` (fail closed).
  - `SharingPrefs { personalMeals; portions; plan; goals; logs; supplements; training: boolean; measurements: MeasurementLevel }`.
  - `DEFAULT_SHARING`: `personalMeals` and `portions` are `true` (ADR-020); `plan`, `goals`, `logs`, `supplements` and `training` are `false` and `measurements` is `'off'` (ADR-033).
  - `FACETS = ['mealName', 'portion', 'plan', 'goals', 'logs', 'measurementsTrend', 'measurements', 'supplements', 'training', 'self'] as const`, `Facet`, and `DIET_FACETS` (`plan` … `training`: seven tags for the six switches).
  - `visibleFacets(viewerId, subjectId, sharing): readonly Facet[]`, in `FACETS` order. `sharing` is the **subject's** prefs; the viewer's own prefs are not an input.
    - When `viewerId === subjectId`, all ten facets.
    - Otherwise: `mealName` iff `personalMeals`; `portion` iff `portions`; `plan`, `goals`, `logs`, `supplements`, `training` iff the switch of the same name; `measurementsTrend` iff `measurements !== 'off'`; `measurements` iff `measurements === 'full'`; `self` **never**.
  - Facet meanings:

    | facet | switch · 012c label | covers |
    |---|---|---|
    | `mealName` | `personalMeals` | name, recipe and portion of the subject's **personal** meals |
    | `portion` | `portions` | the subject's serving scale and personal components on **shared** meals |
    | `plan` | `plan` · "Plano alimentar" | the active plan's structure: slots, portions, exchange groups, equivalents, rules; per-meal exchanges derived from it |
    | `goals` | `goals` · "Objetivos" | daily targets (dietitian, derived, estimated ranges), their source and review labels, plan-fit energy/protein status |
    | `logs` | `logs` · "Registos e cumprimento" | logged meals, compliance against the plan, weekly adherence, scores |
    | `measurementsTrend` | `measurements` ≥ `trend` · "Medidas" | a `Trend` per metric (AC3) and nothing else |
    | `measurements` | `measurements` = `full` | dated values (weight, body fat, waist) and the body data behind estimates (sex, birth year, height) |
    | `supplements` | `supplements` · "Suplementos" | the list: name, dose, timing, source label |
    | `training` | `training` · "Treino" | training days, session times and types, day type |
    | `self` | none | everything else about a person: plan drafts and history, sensitivities and blocked dishes, 029 private modes (`sick`, `freeMeal`, ADR-016), supplement intake records, mute/snooze state, account data. When in doubt, `self`. |
  - Shared-meal names, recipes, attendance and grocery quantities are household data. They are always visible and never pass through `visibleFacets`.
- [ ] AC2 Projection (pure). `projectForViewer(row, facetMap, visible)` returns a shallow copy of `row` holding only keys whose tag is `'household'` or is in `visible`. Hidden keys are **omitted**, not nulled. The input is never mutated.
  - `facetMap: FacetMap<T> = { readonly [K in keyof T]-?: Facet | 'household' }`. A new field on a consumer's row type fails typecheck until it is classified.
- [ ] AC3 Trend (pure). `trendOf(points: readonly { date: IsoDate; value: number }[]): Trend | null`, with `Trend = { direction: 'up' | 'down' | 'stable'; fromWeek: IsoDate; toWeek: IsoDate }`.
  - Points are grouped by ISO week (Monday start). The two latest weeks that have data are compared by their means: `stable` when `|Δ| < TREND_DEADBAND (0.01) × |earlier mean|`, otherwise `up` or `down`. `fromWeek` and `toWeek` are those weeks' Mondays. A peer read (`sdb.peer.trend`, 012d) uses completed weeks only: points before the Monday of the household's current week (Europe/Lisbon, injected clock), so entries made during the current week never change what the other member sees until that week ends. Residual: the weekly cadence still reveals whether at least one entry existed in a completed week.
  - Fewer than two such weeks gives `null`. Invalid dates and non-finite values are ignored. It never throws.
  - The result has exactly these three keys: no value, delta, mean, count, unit or date finer than a week.
- [ ] AC4 Patch parsing (pure). `parseSharingPatch(input: unknown): Result<Partial<SharingPrefs>, 'INVALID_SHARING'>` never throws for any JSON value.
  - Known keys are the eight `SharingPrefs` keys. The seven switches must be booleans and `measurements` must be in `MEASUREMENT_LEVELS`, when present.
  - Unknown keys (for example `personId`, `diet`, `self` or `measurementsTrend`) are dropped, following 012 AC2.
  - Errors: a non-object input (including arrays and `null`), a known key with a wrong value, or no known key at all.
- [ ] AC5 Migration. One generated migration (`pnpm db:generate --name sharing_prefs`) adds eight columns to `person` and nothing else:
  - `share_personal_meals` and `share_portions`: `boolean NOT NULL DEFAULT true`.
  - `share_plan`, `share_goals`, `share_logs`, `share_supplements`, `share_training`: `boolean NOT NULL DEFAULT false`.
  - `share_measurements text NOT NULL DEFAULT 'off'`, with **no CHECK**: the lint rejects `ADD CONSTRAINT` on an existing table, and 011a's exception covers only UNIQUE/FK on a nullable column. The value is validated on write (AC4) and read through `toMeasurementLevel` (fail closed).
  - `check-migrations` reports zero issues. Given person rows created under the previous migration, When this one applies, Then they read `DEFAULT_SHARING`.
- [ ] AC6 Members read. `sdb.members()` adds `sharing: SharingPrefs` (all eight keys) to each item. The exact key set becomes `{ id, displayName, role, isSelf, sharing }`.
  - `GET /api/household` returns it for both members, so each member sees which categories the other shares. It still never returns `userId`, an email or a timestamp.
- [ ] AC7 `PATCH /api/me/sharing` runs behind `requireScope`. Its body is parsed by AC4.
  - A valid body returns 200 `{ sharing }`, the caller's full prefs after the write. An invalid body returns 400 `{ code: "INVALID_SHARING" }` and writes nothing.
  - The write is `sdb.setSharing(patch)`, which updates only `person WHERE id = scope.personId`, and only the given columns plus `updated_at`. No method, route or tool writes another person's sharing columns.
  - A user with no person gets 403 `{ error: "no_household" }`. A cross-origin request gets 403 from 011a's guard.
- [ ] AC8 `PATCH /api/household` runs behind `requireScope`. Its body is `{ name: string | null }`. Checks run in this order:
  1. A caller who is not the owner (`can(role, 'renameHousehold')` is false) gets 403 `{ code: "FORBIDDEN_ROLE" }`, whatever the body. No DB read or write happens.
  2. A missing `name` key, a non-string non-null value, or more than 80 characters after trim gives 400 `{ code: "INVALID_HOUSEHOLD_NAME" }`. Blank becomes `null`.
  3. Success returns 200 `{ household: { id, name } }`. The write is `sdb.renameHousehold(name)`, which updates only `household WHERE id = scope.householdId` and re-checks the role in the trusted zone (`{ ok: false, code: 'FORBIDDEN_ROLE' }` without SQL for a partner; defence in depth for MCP callers).
- [ ] AC9 Revocation and headers. Both PATCH responses have `cache-control: no-store`. Errors follow 012 AC10 (500 `{ error: "internal" }`, no values in logs).
  - Given A turns a switch off and gets 200, When B makes any later request, Then B's response is built from the new prefs. The server keeps no sharing or projected data between requests (no module-level cache; `members()` reads the row every time).
- [ ] Privacy:
  - V1, V3, V6, P8 and P10 below are green.
  - Using `seedHouseholds` (H1: A owner, B partner; H2: C owner), a DB snapshot diff after every PATCH shows only the caller's own `person` row changed (sharing), or only the caller's own `household` row (rename by the owner). B's rename attempt changes nothing.
  - A body or query `personId`, or an `x-person-id` header naming A or C, gives a response byte-identical to the same request without it, and changes only B's row.
  - No response contains another household's ids, names or prefs.
- [ ] pt-PT copy / a11y: N/A here (no UI, no catalog string). For 012c: the section is "O que partilho" (ADR-033) with the six labels above; "Medidas" is a three-option radio group ("Não partilhar", "Só a tendência", "Valores"); the line "Os teus dados de saúde e registos nunca são partilhados." from spec 012 is replaced by "Só é partilhado o que ativares aqui. Podes desligar quando quiseres."
- [ ] Token budget (if MCP): N/A. No tool changes. See the MCP contract below for later tools.

## Design
- **Domain (pure)**: `packages/domain/src/household/visibility.ts` (AC1–AC4), `household/index.ts`, and a re-export from `src/index.ts`. It reuses `IsoDate`, `addDays` and `weekdayOf` from `src/dates.ts` and `Result` (ADR-017).
  - `can(role, action)` gains `'renameHousehold'` (owner only). If 012a has merged, extend its `household/roles.ts`; if not, create it with this single action.
- **Storage: columns on `person`, not a `sharing` table.** Why:
  - Every existing and future person gets the defaults from the DDL, so there is no "missing row" state. A new table cannot be backfilled under the expand-only lint (`INSERT … SELECT` is `unsupported`).
  - Prefs must be readable by the other member and writable only by their owner. `person` already has exactly that shape: it is in `SHARED_EXCLUDED`, reachable only through the fixed projections `members()` and `setSharing`. A `person`-scope table would be open to generic `sdb.own` writes and closed to the other member; a `household`-scope one would need a new exclusion.
  - Both forms pass the lint; neither needs 011a's exception. The only cost is the missing CHECK on `share_measurements` (AC5), covered by the fail-closed read.
  - Prefs are settings, not health data. `TABLE_SCOPE` does not change.
- **`server/db/scoped.ts`**: `members()` gains `sharing` (built by one `sharingFromRow`). It adds `setSharing(patch): Promise<SharingPrefs>` and `renameHousehold(name): Promise<Result<{ id, name }, 'FORBIDDEN_ROLE'>>`.
- **Routes**: `PATCH /api/household` in `server/routes/household.ts` (reuses 012's name normalizer; export it, do not duplicate it). `PATCH /api/me/sharing` next to 011a's `/api/me` route.
- **Files** (about 560 lines): domain `household/{visibility,visibility.property.test,index}.ts` (plus `roles.ts` if absent) and `src/index.ts`; `apps/app/server/db/{schema,scoped}.ts`, `server/db/migrations/**` (generated), `server/routes/household.ts`, the `/api/me` route file, `server/db/scoped.property.test.ts`, `server/routes/{household-rename,sharing}.contract.test.ts`. Docs: `decisions.md` (Proposed ADR), `domain-model.md` (person columns, the facet table), `backlog.md`, `progress.md`.

### Decided for 012d (peer read capability; critical; deps 012b; about 220 lines)
Diet data lives in person tables behind `sdb.own`, which only ever reaches the caller's rows. 012d adds the single read-only way to the other member's rows.
- `PEER_CATEGORY` in `server/db/scope.ts`, typed per table as `'self' | { category, facets, rows?, series? }` (`category` a `DietCategory` or a list of them): a new person table fails typecheck until classified. `facets` is an exhaustive `FacetMap` of the table's row; `rows` is an optional mandatory row predicate (for example "no drafts or superseded versions") ANDed into every peer read; `series` declares the measurement series `trend` may read. `nutrition_profile` is `'self'`. A missing entry or a category outside `DIET_CATEGORIES` is `'self'` (fail closed).
- `sdb.peer.select(name, { where?, orderBy?, limit? })` returns `{ shared: false } | { shared: true, subjectId, visible, rows }`. It is **one SQL statement** that reads the subject's `person` row (with its sharing columns) on `household_id = scope.householdId AND id <> scope.personId`, only while the household has exactly one other member (checked in SQL, independent of `limit`), and on the category's switch (`share_measurements = 'full'` for measurements; any listed category for a list), `LEFT JOIN` the table on `person_id`, `rows` and the caller's `where`. Rows come back **already projected**: `projectForViewer(row, facets, visibleFacets(viewer, subject, prefs))` with the prefs read by that same statement, so a revocation between two calls is always honoured and an unmapped column never leaves. `visible` is that facet set, for projecting anything derived from the rows. A `where` or `orderBy` column also requires its own facet to be shared (gated in the same statement): when it is off the read is `{ shared: false }`, even when the table's category is shared. A `self` or unmapped column, or one of another table, is `invalid_query` (the `where` SQL is walked for columns). Without `orderBy`, rows come back by `id`. `limit` defaults to 100, at most 500. A `'self'` table returns `{ shared: false }` without SQL.
- `sdb.peer.trend(name, { series, filter? })` returns `{ shared: false } | { shared: true, subjectId, trend }` for a `measurements` table when the level is `trend` or `full`. `series` names a declared series: `date` is a `date` column not tagged `self` (a tag other than `household` / `measurements` also needs its own switch), `value` a numeric column tagged exactly `measurements`. `measurementsTrend` may tag only coarse discriminators (text, enum, boolean), never a numeric or date column (a registry error, `invalid_query`). There is no `where`: the only filter is equality on the series' declared `by` columns, coarse metric discriminators tagged `household` or `measurementsTrend` (for example a metric kind, never the date or value column), reviewed like facets, so no predicate can pick out days or bisect values. SQL returns only the means of the two latest completed ISO weeks (see AC3; non-finite values ignored) and `trendOf` runs on them inside the trusted zone, so route and tool code never hold raw values at `trend`.
- `peer` has no insert, update or delete (type test on its key set). No route or tool takes a person id: the peer is the scope's other member.
- Tests (probe tables, one per category): `select` returns rows iff the subject's switch is on at that instant; random interleavings of the subject's `setSharing` and the viewer's reads never return a row after a revocation; no sequence of viewer calls changes any subject row; another household never matches.

### Consumer contract (binding on later specs; 044 audits it)
1. **One rule.** Any response about a person other than the caller is built with `projectForViewer(row, MAP, visibleFacets(viewer, subject, prefs))`. For rows of the other member, `sdb.peer.select` applies it itself with the prefs its own statement read and returns `visible`; anything derived from those rows is projected with that `visible`, never with prefs from a separate `sdb.members()` read (a revocation can land between two statements). The table gate and the field projection are both mandatory.
2. **Read-only.** The viewer gets no write, action or control on shared diet data. Writes stay on `/api/me/*` and `sdb.own`.
3. **No copies.** Diet data is never stored in household rows, the activity feed, notifications or the other member's rows, whatever the switches. It is read live from the subject's tables, so revocation needs no clean-up. Responses carrying it are `no-store`.
4. **Own routes stay own.** `/api/me/*` and default MCP digests return only the caller's data. Reads of the other member are separate, id-free and return `{ shared: false }` when the category is off.

Classification per consumer (anything not listed is `self`):
- **030 planner**: inputs stay server-only. Shared output is unchanged (closed non-diet tuples). The other member's `personal[memberId]` is served only projected: exchange and rule output is `plan`, compliance `logs`, day type `training`, sensitivities and blocked dishes `self`.
- **031 servings**: `HouseholdServing` is unchanged (`portion` on shared meals, `mealName` on personal ones). `PrivateServing`: portions and buckets are `plan`, `dayType` is `training`, compliance is `logs`. It is still computed on read and never stored in household rows.
- **033 Semana**: renders only projected data. A hidden personal meal shows as "personal" with no name, recipe or portion. The other member's diet badges and compliance appear only for categories that member shares, with no controls; by default there are none (safety 8).
- **040 grocery / 042 Compras**: unchanged. Origins are `{ plannedMealId, subjectId | null }`, quantities are household data, and an origin badge names a personal meal only with `mealName`.
- **046 Atividade**: the actor's display name is shared, and an entry about a personal meal is projected with `mealName`. Diet events are never written to the feed, whatever the switches (rule 3).
- **025b / 025b1 / 025b3 measurements and estimates**: `body_measurement` is `measurements`; `estimate_profile` is `['measurements', 'training']`. `Estimate.daily`, `bmr`, `flags` and the review label are `goals`; `basis` weight, body-fat and age fields are `measurements`; training days and sessions are `training`. At `trend`, only `sdb.peer.trend` is used.
- **025c / 025d plan fit**: the energy and protein kinds, `since` and `PlanFitSummary` are `goals`; the skipped-meal kind is `logs`; `prefs` (enabled, snooze, reviewed) are `self`; actions are own-only.
- **025f / 025h supplements**: `supplement` (list, dose, timing, source label) is `supplements`. `supplement_log` (intake) is `self` in v1: ADR-033 shares "list and timing".
- **020 / 022 plan rules**: the active version's structure is `plan` and its targets are `goals`. Drafts, superseded versions and import issues are `self`.
- **044 audit**: e2e as the partner in three states: all diet switches off (default), all on (`full`), and a mix with `trend`. A server test seeds a distinct marker per category in A's data, walks every response for both viewers in each state and asserts that a category's markers reach B iff A enabled it, that `trend` shows no value or day, that B has no control that writes A's data, and that the state after a revocation equals the off state.

### MCP contract (013b and every later tool)
- Tools run on the same `ScopedDb` (013b `resolveScope` from the OAuth user). The other member's data is reachable only through `members()` and `sdb.peer`, and each read is one server function shared by the app route and the tool, so the partner's Claude sees exactly what the partner sees in the app. There is no MCP-only switch, argument or cache.
- No tool input names a person. A read about the other member uses a closed `who: 'me' | 'partner'` enum (default `me`); write actions reject `who`. Shared data is read-only over MCP.
- Sharing switches cannot be set over MCP in v1: model-provided content must not change privacy (safety 11). They are app-only.
- Brief digests (`context`) hold only the caller's data. Partner data is returned only for `who: 'partner'`, so default token cost is unchanged. A tool that adds `who` adds max-size samples with every switch on to `budget-sources.ts` and stays ≤ 800 tokens; `{ shared: false }` is the whole answer when a category is off.
- MCP logs stay 013b's `{ evt, rpc, tool, status, ms }`.

### Proposed ADR (the implementer files it under the next free number)
**Sharing prefs and visibility facets (implements ADR-020 and ADR-033).** Decision: eight prefs as columns on `person` (`share_personal_meals`, `share_portions` default `true`; five diet booleans default `false`; `share_measurements` text default `'off'`, no CHECK, fail-closed read). A pure `visibleFacets` with ten facets (two meal facets, seven diet tags, `self`) plus an exhaustive `FacetMap` projection is the single place that decides cross-person visibility. `self` is the default class for anything ADR-033 does not name: plan drafts, sensitivities, private modes, supplement intake, mute state. Plan-fit status goes with `goals`. Measurement trend is a derived `Trend` (direction between two weekly means, 1% dead band, week-level dates). Peer reads go through `sdb.peer` (012d), one statement per read, no ids from clients. Diet data is never copied into shared rows. Switches are app-only, not settable over MCP. Why: one testable rule, typecheck forces classification, revocation works with no clean-up. Alternatives: a `sharing` table (rejected: missing-row state, no backfill, wrong scope shape); pgEnum for the level (rejected: new pattern for one column); two booleans for the level (rejected: an invalid fourth state); per-field prefs (rejected: no need, more UI).

## Test plan
- **Property tests** (domain, fast-check, seeded, ≥ 200 runs; ids drawn from a pool of 3):
  - V1 (default private): with all six diet switches off and any meal prefs, for `viewer ≠ subject` the result is a sublist of `['mealName', 'portion']`, and projecting any row with any `FacetMap` yields no key tagged with a diet facet or `self`.
  - V2: for `viewer = subject`, the result equals `FACETS`.
  - V3 (iff): for `viewer ≠ subject` and any prefs, each facet is in the result iff its AC1 condition holds; `self` is never in it; `measurements ∈ r ⇒ measurementsTrend ∈ r`; turning any switch off never adds a facet.
  - V4 projection: output keys are exactly the visible or `'household'` keys, values are `===` the input's, and the deep-frozen input is unchanged.
  - V5: `parseSharingPatch` never throws on `fc.jsonValue()`. On `ok`, the value has only known keys with valid values, at least one. `toMeasurementLevel` returns `'off'` for every string except the two levels.
  - V6 (trend hides values): for random series with 7-digit sentinel values, `trendOf` is `null` or has exactly the three keys, both weeks are Mondays with `fromWeek < toWeek`, and its JSON contains no input value and no input date that is not a Monday. Doubling every value gives the same result. With `measurements: 'trend'`, V4 drops every key tagged `measurements`.
- **Scoped property tests** (pglite, ≥ 100 runs):
  - P5 is updated to the new exact key set.
  - P8 (own switches only): for any actor X and patch, `setSharing` changes only X's `person` row, and only its sharing columns and `updated_at`. For any sequence of `ScopedDb` calls by Y (012's P6 generator plus `setSharing` and `renameHousehold`), X's sharing columns are unchanged.
  - P9: `renameHousehold` writes nothing for a partner; for the owner it writes only that household.
  - P10 (revocation): for random interleavings of X's `setSharing` and Y's `members()` on separate `scopedDb` instances over one database, every read equals a model that applied the patches so far. No read ever returns an earlier state.
- **Contract tests** (pglite through `app.request()`): AC6–AC9 and the Privacy ACs, including the snapshot diffs, the forged-id variants, the cross-origin 403, and on → off → B's next `GET /api/household` shows off.
  - Migration test: 010's upgrade-path test, extended with persons inserted before `sharing_prefs` that read `DEFAULT_SHARING` after it; a row whose `share_measurements` is set to garbage by raw SQL reads `'off'`.
- **E2E**: none (012c, 044).

## Out of scope
Screens and copy (012c). The peer read capability (012d). Projection code and peer routes inside the consumers (each item owns its own under the contract). Per-field, per-meal or time-limited sharing. Sharing with anyone outside the household. Setting switches over MCP. Display-name edits. Ownership transfer.

## Risks / notes
- **Parallel migrations**: 011a, 012a and 012b each generate a migration. Whichever merges later rebases, deletes its own unmerged migration and regenerates it. Merged migrations are never edited.
- **Inference**: a personal meal's ingredients reach the shared list even when its name is hidden (ADR-020). `trend` reveals that a weekly mean moved by 1% or more; that is what "direction" means. Shared `goals` ranges allow a rough guess at body size. Each member can see which categories the other shares. 012c copy says so under the switches.
- **Revocation cannot unsee**: a copy already on the other member's device, or in their Claude conversation, stays there. Revocation stops every later read (AC9). 012c copy says so.
- **Docs that still state the old rule** and must change with the owner's approval: `docs/safety.md` rule 10, spec 012's "Decided for 012b/012c" notes, `docs/domain-model.md` (plan rules line), and the backlog rows for 012b, 044, 046 and a new 012d.
- **Owner steps**: approve this critical spec. There is no env change and no secret.
