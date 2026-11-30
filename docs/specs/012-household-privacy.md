---
id: 012
slug: household-privacy
milestone: M1
critical: true         # privacy boundary between household members; the scoping layer that 013 (MCP) and every person-data item reuse
deps: [011a]
blocked_on: ""
---

# 012 — Household privacy core: `scopedDb`, scope resolution, household create

The full item is about 1,700 changed lines, so it is split into four: **012** (this spec: scoping layer, import boundary, household create and read; no migration, no UI, so it depends only on 011a), **012a** (invites, `can(role, action)`), **012b** (visibility prefs, rename) and **012c** (pt-PT screens and e2e, needs 011b). The design of 012a–c is settled below ("Decided for …") so their specs stay thin. The split is recorded in `docs/backlog.md`.

## Goal
Rule 4 and safety 10 say a member must never read the other's health, measurement, supplement, compliance or log data, through any path. Later items add those tables, and 013 adds MCP tools that act on model-provided input. Isolation therefore has to come from structure, not from each query remembering a `WHERE person_id`. This item makes `scopedDb(scope)` the only data capability that route and MCP code ever hold. A `Scope` is minted only from the authenticated user. Person rows are filtered and forced to that person, household rows to the household, and the `person` table is reachable only through fixed projections. Raw `Db`, table objects and `drizzle-orm` are lint-banned outside `server/db`. It also delivers household create, so a signed-in user gets a `Scope` at all.

## Acceptance criteria
Assumption: 011a's `requireSession` sets `c.var.user = { id, email, name }`. If the names differ, adapt the names and keep the behaviour.

- [ ] AC1 Scope. `resolveScope(db, userId)` in `server/db/scoped.ts` returns `Scope | null`, with `{ personId, householdId, role }` read from `person` where `user_id = userId`. `Scope` is a branded readonly type whose minting function is module-private (tests mint through `server/db/test/scope.ts`). A type test (`expectTypeOf`) shows that a plain `{ personId, householdId, role }` object is not assignable to `Scope`.
- [ ] AC2 Middleware. `requireScope` runs after `requireSession`. It sets `c.var.sdb: ScopedDb`, and returns 403 `{ error: "no_household" }` when there is no person.
  - Ids come only from the session. With A's cookie, adding `?personId=<C>`, an `x-person-id: <C>` header or a body `personId` gives a response byte-identical to the same request without them.
- [ ] AC3 Own rows. For every table in `PERSON_TABLES`, `sdb.own` offers four methods:
  - `select(name, { where?, orderBy?, limit? })` returns only rows with `person_id = scope.personId`. `where` is a callback that receives only that table's columns and a curated `ops` set (`eq ne gt gte lt lte and or not inArray isNull isNotNull like`). The person filter is ANDed outside the callback, so no predicate can widen it.
  - `insert(name, values | values[])` forces `person_id`.
  - `update(name, set, where)` and `delete(name, where)` touch only the scoped person's rows and return the affected rows or count.
  - If insert values or an update `set` carry `id`, `personId`, `person_id`, `householdId` or `household_id` (for example, a spread of parsed MCP input), the call throws `ScopeViolation(code, table)` before any SQL and writes nothing. The error message holds only the code and the table name.
- [ ] AC4 Shared rows. `sdb.shared` has the same four methods for every table in `SHARED_TABLES`, filtered and forced on `household_id = scope.householdId`.
  - `SHARED_TABLES` is the household-scoped tables minus `SHARED_EXCLUDED`: `person` now, plus `household_invite` from 012a.
  - Both members of a household read and write the same rows. A member of another household never sees or changes them.
- [ ] AC5 Projections. These are the only reads of `household` and `person`: `sdb.household()` returns `{ id, name }` for the scope's household, and `sdb.members()` returns `[{ id, displayName, role, isSelf }]` for that household, owner first. The keys are exactly these: never `userId`, an email or a timestamp.
- [ ] AC6 Registry.
  - `TABLE_SCOPE` becomes `as const satisfies Record<TableName, …>`, so `PersonTableName` and `SharedTableName` are literal unions derived from it.
  - A test asserts that `PERSON_TABLES` equals every `person` entry, and `SHARED_TABLES` equals every `household` entry minus `SHARED_EXCLUDED`, where each exclusion has a commented reason.
  - `root`, `user` and `system` tables are unreachable through `ScopedDb`.
  - `ROW_ARBITRARIES` (`server/db/test/row-arbitraries.ts`) is typed `Record<PersonTableName | SharedTableName, …>`, so adding a scoped table without a synthetic arbitrary fails typecheck.
- [ ] AC7 Boundary. `eslint/db-boundary.js` (wired in `eslint.config.js`) applies to `apps/app/server/**`, except `server/db/**`, `server/auth/**` and tests. It bans imports of:
  - `drizzle-orm` and its subpaths;
  - `**/db/schema`, `**/db/auth-schema`, `**/db/client`, `**/db/types` and `**/db/test/**` (the test scope minter);
  - `@electric-sql/pglite`, `pg`, `drizzle-orm/node-postgres` and `@vercel/functions` (driver per ADR-024; formerly `@neondatabase/serverless`).

  Route and 013 MCP code therefore receive the `sdb` and `onboarding` capabilities through context variables, never `Db` or table objects. A lint test shows every ban firing for `server/routes/x.ts` and `server/mcp/x.ts`, and none for `server/db/x.ts`.
- [ ] AC8 Create. `POST /api/household` takes `{ name?: string | null }`.
  - For a session user with no person, it returns 201 `{ household: { id, name }, me: { personId, role: "owner" } }`. One transaction inserts the household and the person (`role 'owner'`, `user_id`, `display_name` = the session user's name).
  - The name is trimmed, and blank becomes null. Over 80 characters gives 400 `{ code: "INVALID_HOUSEHOLD_NAME" }`, checked before any DB read.
  - A user who already has a person gets 409 `{ code: "ALREADY_IN_HOUSEHOLD" }`, and nothing is written.
  - Two concurrent creates by the same user give exactly one household and one 409.
  - No `nutrition_profile` is created (022 does that).
- [ ] AC9 Read. `GET /api/household` (behind `requireScope`) returns 200 `{ household, members }` as in AC5. `GET /api/me` gains `household: { id, name, role } | null`. Every `/api/household*` and `/api/me` response has `cache-control: no-store`.
- [ ] AC10 Errors. `ScopeViolation` and DB errors return 500 `{ error: "internal" }`. `app.onError` logs only `err.name` and the SQLSTATE, never the message, the query or its params (Drizzle query errors embed params). A logger spy shows that no row value appears in the logs.
- [ ] Privacy:
  - The property tests P1–P7 below are green.
  - Contract tests use `seedHouseholds` (H1: A owner, B partner; H2: C owner) linked to synthetic auth users. A's and B's `GET /api/household` both list exactly {A, B}, and C's lists {C}.
  - No response from any route contains another household's ids or names, or any member's `user_id` or email.
  - A DB snapshot diff after every request A makes shows no change to B's or C's rows.
  - Fixtures are synthetic.
- [ ] pt-PT copy / a11y: N/A. There is no UI; 012c maps the codes to catalog strings.
- [ ] Token budget (if MCP): N/A. 013 builds tool handlers on `resolveScope(db, oauthUserId)` and `scopedDb` under the same boundary (`server/mcp/**`).

## Design
- **Domain (pure)**: none in 012. Scoping is persistence, and the 010 DB constraints already cap a household at 2 people. 012a and 012b add `packages/domain/src/household/*`.
- **`server/db/scoped.ts`** (about 170 lines):
  - `Scope`, `resolveScope` and `ScopeViolation`.
  - `createScopedDb(db, scope, registry)`, with `scopedDb(db, scope)` bound to `PROD_REGISTRY`. The registry parameter lets tests add probe tables.
  - Tables are addressed by registry **name**, never by object.
  - `sdb.transaction(fn)` passes `fn` a `ScopedDb` with the same scope on the transaction.
  - Joins and aggregates that later items need become new `ScopedDb` methods here, each with an entry in the property suite. Raw `Db` is never handed out.
- **`server/db/scope.ts`**: the literal typing, `PERSON_TABLES`, `SHARED_TABLES` and `SHARED_EXCLUDED`.
- **`server/db/onboarding.ts`**: `createHousehold(db, user, input)`. Pre-scope operations live here in the trusted zone; 012a adds `acceptInvite`.
- **`server/http/scope.ts`**: `requireScope(db)` closes over `db` and sets `c.var.sdb`. `c.var.onboarding` exposes the bound pre-scope functions. No route `Variables` type contains `db`.
- **Routes**: `server/routes/household.ts` (POST and GET), the `/api/me` extension, `app.ts` wiring and the `onError` hardening.
- **No Postgres RLS for now**: pglite runs as a superuser, which bypasses RLS, so tests could not prove it; on pooled Neon it costs a transaction plus `SET LOCAL` per request. The capability layer is exhaustively property-tested instead. Revisit in 066 (owner question 4).
- **DB**: no migration. 012 uses 010's `household` and `person` and 011a's `person.user_id`.
- **UI**: none.
- **ADR** (next free number, lands in this PR):
  - capability-based scoping (`scopedDb`, the branded `Scope`, the import boundary, name addressing);
  - no RLS for now;
  - `role` means household admin only. Whoever creates the household is `owner`. Diet features follow the nutrition profile, not the role.
  - the 012a and 012b decisions below.
- **Files** (about 560 lines):
  - `server/db/{scoped,scope,onboarding}.ts`, `server/http/scope.ts`, `server/routes/household.ts`, `server/app.ts`, `eslint/db-boundary.js`, `eslint.config.js`.
  - Tests: `server/db/{scoped.property,scoped,scope}.test.ts`, `server/db/test/{probe,predicates,row-arbitraries,scope}.ts`, `server/routes/household.contract.test.ts`, `server/test/db-boundary-lint.test.ts`.
  - Docs: `decisions.md`, `domain-model.md` (scoping section), `backlog.md`, `progress.md`.

### Decided for 012a (invites, critical)
- **Table** `household_invite` (household scope, in `SHARED_EXCLUDED`; only `server/db/invites.ts` touches it):
  - Columns: `household_id` FK `CASCADE`; `created_by_person_id` FK `CASCADE`; `email` (normalized, ≤ 254); `token_hash text UNIQUE` (`CHECK` 64 hex characters); `expires_at`; `accepted_at`; `accepted_by_person_id` FK `SET NULL`; `revoked_at`; timestamps.
  - A partial unique index allows one open invite per household. The migration is create-only.
- **Token**: 32 bytes from `crypto.getRandomValues`, encoded base64url (43 characters). It is shown once, only its SHA-256 is stored, and it is never logged.
- **Link**: `${config.baseURL}/convite#<token>`, built from 011's `AuthConfig` and never from the Host header.
  - Because the token is in the fragment, it never reaches requests, access logs or Referer.
  - The SPA strips it with `history.replaceState` and keeps it in `sessionStorage` across sign-in. It is cleared after accept or failure.
- **Lifetime**: expires after 72 h (injected clock). A new invite revokes the open one.
- **Create** `POST /api/household/invite {email}` returns 201 `{ url, expiresAt }`. Rejections:
  - 403 `FORBIDDEN_ROLE` when the caller is not the owner (`can(role, 'invite')`);
  - 409 `HOUSEHOLD_FULL` when the household already has 2 members;
  - 400 `INVITE_EMAIL_INVALID` (shape) or `INVITE_EMAIL_SELF`;
  - 400 `INVITE_EMAIL_NOT_ALLOWED`. Only the owner, who configured the allowlist, can trigger it.
- **Revoke and read**: `DELETE /api/household/invite` returns 204 and is idempotent. `GET /api/household` adds `invite: { email, expiresAt, status } | null`; the partner always gets `null`, and the token and hash are never returned.
- **Accept** `POST /api/invites/accept {token}` (session only, no scope) returns 201 `{ household, me }`:
  - A user who already has a person gets 409 `ALREADY_IN_HOUSEHOLD`. This is checked before the token is looked at, so it reveals nothing about it.
  - Otherwise, one transaction:
    - runs `UPDATE … SET accepted_at WHERE token_hash = sha256(token) AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now AND email = <session email> RETURNING household_id`;
    - then inserts the `partner` person.
  - Malformed, unknown, expired, used, revoked, wrong-email, full-household and constraint failures all return the byte-identical 400 `{ code: "INVITE_INVALID" }` and write nothing. Of two racing accepts, exactly one wins.
- **Create guard**: `POST /api/household` returns 409 `INVITE_PENDING` while an open, unexpired invite exists for the session email.
- **No extra rate limit**: guessing a 256-bit token is infeasible, and the uniform error leaves no oracle.
- **Domain** `household/{invite,roles}.ts`: `inviteStatus(invite, now)`, `HOUSEHOLD_MAX_MEMBERS = 2` and `can(role, action)`, with property tests (accepted and revoked dominate; expired iff `now ≥ expiresAt`).

### Decided for 012b (visibility prefs + rename, critical) — superseded in part by ADR-033; see docs/specs/012b-visibility-prefs.md
- **Columns**: `person.share_personal_meals boolean NOT NULL DEFAULT true` (owner decision, ADR-020: sharing is the default, hiding is the option) and `person.share_portions boolean NOT NULL DEFAULT true`. Both are `ADD COLUMN` with a default, so the lint passes.
  - These are sharing settings, not health data. They live on `person`, and `members()` gains `sharing`, so each member sees what the other shares.
- **Domain** `household/visibility.ts`:
  - `Facet = 'mealName' | 'portion' | 'diet'`.
  - `visibleFacets(viewerId, subjectId, sharing)` gives the subject every facet. Another viewer gets at most `mealName` (personal meals) and `portion`, as the prefs allow.
  - `diet` is never visible to another viewer. It covers exchanges, macros, targets, compliance, scores, logs, measurements, supplements, athlete data and plan rules.
  - Shared-meal names are household data and always visible.
  - A property test asserts `diet` is never in the result for any viewer ≠ subject.
- **API**: `PATCH /api/me/sharing {personalMeals?, portions?}` changes only the caller's own row. `PATCH /api/household {name}` is owner-only.
- **Consumers**: 030, 031, 033, 040 and 042 must project household rows that are about a person through `visibleFacets`, including grocery origin badges for personal meals. 044 audits this.

### Decided for 012c (pt-PT screens, not critical)
- Screens: `/casa/nova` "Criar casa" (optional name, hint for invitees); `/convite` "Aceitar convite" (a signed-out visitor goes to Entrar with `next=/convite`); Eu → Casa with the member list, the owner's invite form (link with "Copiar ligação" and "Partilhar" via Web Share, expiry, "Cancelar convite") and sharing switches under "O que a outra pessoa vê", with the fixed line "Só é partilhado o que ativares aqui. Podes desligar quando quiseres." The `_app` guard sends users with `household: null` to `/casa/nova`.
- 44 px targets, 360 px, axe clean. e2e with two browser contexts: the owner invites, the partner accepts and has no invite controls; reusing the link shows the `INVITE_INVALID` copy.

## Test plan
- **Property tests** (`scoped.property.test.ts`; fast-check `asyncProperty`, seeded, ≥ 100 runs, one pglite per file, probe rows truncated between runs):
  - **Probe tables**: `probe_person_item (person_id FK CASCADE, label, qty int, flag bool null)` and `probe_household_item` (the same columns keyed on `household_id`). Both are created by SQL in `test/probe.ts`, outside `schema.ts`, and added through a test registry.
  - **Generators**: rows owned by a random member of A, B or C; predicate ASTs (depth ≤ 3 over the `ops` set), which `test/predicates.ts` compiles both to the `where` callback and to a JS model predicate; random `limit` and `orderBy`.
  - P1 `select`: for any actor X, row set and predicate, the result equals the model filter applied to X's own rows (or to X's household's rows for `shared`). Nothing leaks and nothing is lost.
  - P2 `update` and P3 `delete`: other people's or households' rows are deep-equal before and after, and the changed rows are a subset of X's matching rows.
  - P4 `insert`: values with forged scope keys or `id` throw `ScopeViolation` and leave the row count unchanged. Otherwise every new row carries X's scope.
  - P5 `members()` and `household()`: ids are a subset of X's household, and the key sets are exact.
  - P6: random op sequences inside `sdb.transaction` keep P1–P4; a throw rolls everything back.
  - P7 generic: P1–P4 with an empty predicate over every production `PERSON_TABLES` and `SHARED_TABLES` entry through `ROW_ARBITRARIES`, respecting unique constraints. This covers `nutrition_profile` now and every future table automatically.
- **Contract tests** (pglite through `app.request()`): AC2, AC8–AC10 and the Privacy ACs, including the concurrent create and the snapshot diffs.
- **Unit tests**: the AC6 registry, the AC7 lint (ESLint `lintText`, as in `i18n-lint.test.ts`) and the AC1 type test.
- **E2E**: none (012c).

## Out of scope
Invites (012a), prefs and rename (012b), UI (012c); leaving or removing a member, ownership transfer, display-name edits; export and delete (066); RLS; sending invite emails (no provider: the owner shares the link); cleaning up old invites.

## Risks / notes
- **Drizzle generics**: if per-name typing gets heavy, keep the runtime contract and narrow the types per method. Never fall back to `any`.
- **Data about a person in household tables** (servings, grocery origins) is readable by both members by design. Hiding it is a projection concern (012b), not a scoping one. 031 must choose a person or household scope for `MealServing` with this in mind.
- **Partner creates first**: if the partner creates a household first, they become its `owner` (admin only). The 012a `INVITE_PENDING` guard covers the case where an invite already exists (owner question 3).
- **Owner steps**: none beyond approving this critical spec. There is no env change, no migration and no secret.
