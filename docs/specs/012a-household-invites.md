---
id: 012a
slug: household-invites
milestone: M1
critical: true         # privacy boundary between households (joining one), single-use secret tokens, new table + migration
deps: [012]
blocked_on: ""
---

# 012a — Household invites: hashed single-use link, create/revoke/accept, `can(role, action)`

Split from 012. The design was settled in spec 012 ("Decided for 012a") and approved by the owner (issue #11, ADR-020). This spec only makes it implementable and does not re-decide anything. Screens are in 012c.

## Goal
A household is created by one member (012). The second member can only join through an invite from the owner, so nobody can join a household by guessing ids or emails. The invite is a 256-bit secret shown once, bound to the invitee's allowlisted email, valid for 72 h and usable once. Every failure on accept looks the same, so an outsider learns nothing about which tokens or households exist. This unblocks 012c and every two-person flow (029b, 030+).

## Acceptance criteria
Assumptions: 011a's `requireSession` sets `c.var.user = { id, email, name }` with `email` already normalized, and its same-origin guard covers every mutating `/api/*` route. 012 provides `Scope`, `scopedDb`, `requireScope`, `c.var.onboarding`, `SHARED_EXCLUDED` and `app.onError` hardening. If names differ, adapt the names and keep the behaviour.

- [ ] AC1 Domain. `packages/domain/src/household/` exports:
  - `HOUSEHOLD_MAX_MEMBERS = 2`, `INVITE_TTL_MS = 72 * 3600 * 1000` and `inviteExpiresAt(now) = now + INVITE_TTL_MS` (epoch ms).
  - `inviteStatus({ expiresAt, acceptedAt, revokedAt }, now)` returns `'accepted' | 'revoked' | 'expired' | 'open'`. Precedence: accepted, then revoked, then expired iff `now >= expiresAt`, else open.
  - `can(role, action)` with `HouseholdRole = 'owner' | 'partner'` and `HouseholdAction` including `'invite'` (create, revoke and see the invite), which only the owner may do. 012b adds `'renameHousehold'`. Whichever item merges first creates `roles.ts`, and the other extends it.
- [ ] AC2 Create. The owner sends `POST /api/household/invite { email }` and gets 201 `{ url, expiresAt }`, where `url = ${config.baseURL}/convite#<token>` and `expiresAt` is ISO 8601.
  - The token is 32 bytes from `crypto.getRandomValues`, encoded as base64url without padding (43 characters, `^[A-Za-z0-9_-]{43}$`). Only `sha256(token)` (64 lowercase hex characters) is stored. `baseURL` comes from 011's `AuthConfig`, never from the `Host` or `X-Forwarded-Host` header.
  - The stored email is trimmed and lowercased. `expires_at = inviteExpiresAt(clock())`.
  - In one transaction, an open (not accepted, not revoked) invite of the household gets `revoked_at = clock()`, and the new one is inserted. After any sequence of creates, at most one invite is open.
- [ ] AC3 Create rejections, checked in this order, writing nothing:
  1. 403 `{ code: "FORBIDDEN_ROLE" }` when `!can(scope.role, 'invite')`. This is decided from the body-independent scope, before any parsing.
  2. 400 `{ code: "INVITE_EMAIL_INVALID" }` for a missing, non-string, malformed or over-254-character email (the shape check reuses 011's, no DB read).
  3. 400 `{ code: "INVITE_EMAIL_SELF" }` when it equals the session email after normalization.
  4. 400 `{ code: "INVITE_EMAIL_NOT_ALLOWED" }` when it is not in `config.allowedEmails`.
  5. 409 `{ code: "HOUSEHOLD_FULL" }` when the household already has `HOUSEHOLD_MAX_MEMBERS` people (counted after taking the household lock, see Design).
- [ ] AC4 Revoke. `DELETE /api/household/invite` by the owner sets `revoked_at` on the open invite and returns 204. With no open invite it still returns 204 and writes nothing. The partner gets 403 `FORBIDDEN_ROLE`.
- [ ] AC5 Read. `GET /api/household` gains `invite: { email, expiresAt, status } | null`:
  - For the owner, it is the household's single not-accepted, not-revoked invite, with `status` `'open' | 'expired'` from `inviteStatus`, or `null` if there is none.
  - For the partner, it is always `null`.
  - The keys are exactly these. No response ever contains the token (except the AC2 `url`), the hash, the invite id or `created_by_person_id`.
- [ ] AC6 Accept. `POST /api/invites/accept { token }` sits behind `requireSession` only, not `requireScope`.
  - If the session user already has a person, the response is 409 `{ code: "ALREADY_IN_HOUSEHOLD" }`. This is checked before the body is parsed, and nothing is written.
  - Otherwise, one transaction locks the household and then runs `UPDATE household_invite SET accepted_at = $now, accepted_by_person_id = … WHERE token_hash = sha256(token) AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > $now AND email = <session email> RETURNING household_id`. It then checks member count < `HOUSEHOLD_MAX_MEMBERS` and inserts the person (`role 'partner'`, `user_id`, `display_name` = the session user's name). The response is 201 `{ household: { id, name }, me: { personId, role: "partner" } }`.
  - No `nutrition_profile` is created (022 does that, per ADR-018).
- [ ] AC7 Uniform failure. Every other failure returns byte-identical status, headers and body: 400 `{ code: "INVITE_INVALID" }`, the whole transaction rolls back, and no row changes. That covers a missing or non-string body, a malformed token, an unknown, expired, accepted or revoked token, the wrong session email, a full household, and any constraint or serialization error (`23505`, `23503`, `40P01`, `40001`).
- [ ] AC8 Races (pglite and `Promise.all`). Two accepts of one token give exactly one 201 and one `INVITE_INVALID`. A create racing an accept of the old invite ends with either 2 members and `HOUSEHOLD_FULL`, or the old invite revoked and `INVITE_INVALID`, never both. Two concurrent creates leave exactly one open invite.
- [ ] AC9 Create guard. `POST /api/household` (012) returns 409 `{ code: "INVITE_PENDING" }` and writes nothing while any invite with `email` = the session email is open at `clock()`. The check runs after `ALREADY_IN_HOUSEHOLD`, inside 012's create transaction. Once the invite is revoked or expired, create works again.
- [ ] AC10 Hygiene. Every `/api/household/invite*` and `/api/invites/*` response has `cache-control: no-store`. A logger spy over all AC2–AC9 cases shows that no token, hash or email string ever reaches the logs (012's `onError` logs only `err.name` and the SQLSTATE).
- [ ] Privacy:
  - `household_invite` is `'household'` in `TABLE_SCOPE` and listed in `SHARED_EXCLUDED` with a reason ("holds secret hashes and an email; only `server/db/invites.ts` may touch it"). It is not a `SharedTableName`: a type test and a runtime test show `sdb.shared` rejects it.
  - Using `seedHouseholds` plus a third synthetic user D (allowlisted in the test config, no person):
    - C (H2 owner) cannot see, revoke or replace H1's invite. C's `DELETE` leaves H1's invite unchanged, and C's `GET` shows only H2's.
    - B (H1 partner) gets 403 on create and revoke, and `invite: null` on read.
    - D accepts H1's invite and joins H1 only. A DB snapshot diff shows that only `household_invite` (one row) and `person` (one row) changed.
    - A failed accept by D, or any request by A, B or C, leaves the other households' rows unchanged.
  - Fixtures are synthetic (`a@example.com` … `d@example.com`).
- [ ] pt-PT copy / a11y: N/A. There is no UI. 012c maps `FORBIDDEN_ROLE`, `HOUSEHOLD_FULL`, `INVITE_EMAIL_*`, `INVITE_INVALID`, `INVITE_PENDING` and `ALREADY_IN_HOUSEHOLD` to catalog strings.
- [ ] Token budget (if MCP): N/A. There are no MCP tools; invites are app-only.

## Design
- **Domain (pure)**: `packages/domain/src/household/{invite,roles,index}.ts`, re-exported from `src/index.ts`. They hold the AC1 functions and types. Instants are epoch-ms numbers and the clock is passed in.
- **Token helpers** (`server/db/invite-token.ts`, pure apart from `crypto`):
  - `newInviteToken()`, `hashInviteToken(token)` (`node:crypto` `createHash('sha256')`, hex), `isInviteTokenShape(s)` and `inviteUrl(baseURL, token)`.
  - The token and hash live only in local variables. They are never put in errors, logs or thrown messages.
- **`server/db/invites.ts`** (trusted zone, the only module that imports the `householdInvite` table):
  - `inviteOps(db, scope, clock)` gives `{ create(email), revoke(), current() }`. It is exposed to routes as `sdb.invites`, which `scopedDb` binds with the same scope, so routes still never hold `Db`.
    - Each method re-checks `can(scope.role, 'invite')` and returns `FORBIDDEN_ROLE` without SQL for a partner, as defence in depth for 013 callers (the same pattern as 012b's `renameHousehold`).
  - `acceptInvite(db, user, token, clock)` gives `{ ok: true, household, me } | { ok: false }` and is exposed through `c.var.onboarding.acceptInvite`.
  - `hasOpenInviteFor(tx, email, now)` is used by 012's `createHousehold` for AC9.
  - **Lock order** (prevents deadlocks; AC8): every operation first takes `SELECT … FROM household WHERE id = $h FOR UPDATE`, and only then touches invite or person rows.
    - Accept first reads `household_id` by `token_hash`, with no lock, to know which household to lock. If no row matches, it fails with `INVITE_INVALID`.
    - Person inserts take `FOR KEY SHARE` on the household, so create and accept serialize.
  - Every DB error inside `acceptInvite` maps to `{ ok: false }`.
- **API** (`server/routes/invite.ts`):
  - `POST`/`DELETE /api/household/invite` sit behind `requireScope`. `POST /api/invites/accept` sits behind `requireSession`.
  - `parseInviteEmail(body, selfEmail, allowed)` is pure and returns the AC3 codes 2–4. It reuses 011's `normalizeEmail` and `isEmailShape` from `server/auth/config.ts`, which this PR exports if 011 kept them private.
  - `GET /api/household` (012) adds `invite` via `sdb.invites.current()`.
  - `createApp` gains `clock?: () => Date` (default `() => new Date()`), which is threaded to invites and onboarding. Tests inject a fake clock.
- **DB** (migration `--name household_invite`, generated and create-only, lints clean under ADR-023 with no rule change):
  - Table `household_invite`:
    - `id` and timestamps;
    - `household_id uuid NOT NULL` FK → household `CASCADE`;
    - `created_by_person_id uuid NOT NULL` FK → person `CASCADE`;
    - `email text NOT NULL`, with CHECK `char_length(email) <= 254 AND email = lower(btrim(email))`;
    - `token_hash text NOT NULL`, with UNIQUE and CHECK `token_hash ~ '^[0-9a-f]{64}$'`;
    - `expires_at timestamptz NOT NULL`;
    - `accepted_at timestamptz NULL` and `accepted_by_person_id uuid NULL` FK → person `SET NULL`;
    - `revoked_at timestamptz NULL`.
  - Check constraints: `NOT (accepted_at IS NOT NULL AND revoked_at IS NOT NULL)` and `accepted_by_person_id IS NULL OR accepted_at IS NOT NULL`.
  - Partial unique index `household_invite_one_open_key ON (household_id) WHERE accepted_at IS NULL AND revoked_at IS NULL`.
  - `scope.ts`: `TABLE_SCOPE.household_invite = 'household'` and `SHARED_EXCLUDED` gains it.
- **UI**: none (012c: `/convite` reads the fragment, strips it with `history.replaceState`, keeps it in `sessionStorage` across sign-in and clears it after accept or failure).
- **Files** (about 560 lines; generated SQL, snapshot and journal excluded):
  - Domain: `packages/domain/src/household/{invite,roles,index}.ts`, their `*.property.test.ts`, and `src/index.ts`.
  - Server: `server/db/{schema,scope,invites,invite-token,onboarding,scoped}.ts`, `server/db/migrations/**` (generated), `server/routes/{invite,household}.ts`, `server/app.ts`, `server/auth/config.ts` (exports only).
  - Tests: `server/db/{invites,invite-token,schema,scope}.test.ts`, `server/routes/invite.contract.test.ts`, `server/db/test/fixtures.ts` (user D helper).
  - Docs: `docs/domain-model.md` (invite table, status), `docs/progress.md`, `docs/backlog.md` (status only, by the implementer), and the proposed ADR below into `docs/decisions.md`.

### Proposed ADR (implementer adds it with the next free number)
- **Household invites (implements ADR-020 / spec 012 "Decided for 012a")**:
  - Invite rows are reachable only through `sdb.invites` (owner-gated by `can`) and `onboarding.acceptInvite`, never through `sdb.shared`.
  - Every invite and person mutation locks the household row first (`FOR UPDATE`), which gives one lock order and no deadlocks.
  - `GET /api/household` shows only the single not-accepted, not-revoked invite (`open` or `expired`).
  - Times come from an injected `clock` in `createApp`.
  - No new dependency (`node:crypto` is built in).
- **Why**: one lock order makes the AC8 races deterministic. Keeping invites out of `sdb.shared` keeps hashes and emails away from generic household reads.
- **Alternatives**: `SERIALIZABLE` with retry (more code, and pglite cannot exercise it); a separate rate limit (rejected in 012: 256-bit tokens plus a uniform error leave no oracle).

## Test plan
- **Property tests** (fast-check, seeded, ≥ 200 runs for domain, ≥ 100 `asyncProperty` runs for pglite):
  - D1 `inviteStatus`: if `acceptedAt` is set the status is `accepted`, whatever the other fields; else if `revokedAt` is set it is `revoked`; else it is `expired` iff `now >= expiresAt`. It is monotone: once a status is not `open`, it stays not `open` for any later `now`.
  - D2 `inviteExpiresAt(now) - now === INVITE_TTL_MS`. `can` is total over role × action, the owner can do every action, and the partner cannot `invite`.
  - T1 token: `newInviteToken()` matches the 43-character shape, and `hashInviteToken` gives 64 hex characters and is deterministic. `isInviteTokenShape` rejects any string of another length or alphabet.
  - I1 invite sequences: random sequences of create (random allowlisted or invalid emails), revoke, accept (valid, stale or forged tokens, random users) and clock advances over H1/H2/D. After each step:
    - at most one open invite exists per household;
    - no household has more than 2 people;
    - each person row added by an accept matches exactly one invite with `accepted_by_person_id`;
    - rows of households the actor does not belong to (or does not join) are deep-equal before and after.
  - I2 uniform failure: for any failing accept input (generated across all AC7 causes), the response equals the canonical `INVITE_INVALID` response byte for byte, and the DB snapshot is unchanged.
- **Contract tests** (pglite through `app.request()`, fake clock, test `AuthConfig` with `baseURL https://prato.example` and allowlist {a, b, c, d}@example.com):
  - Every rejection and success in AC2–AC10, with exact bodies and headers.
  - The `url` host comes from config even with a forged `Host: evil.example`.
  - Expiry is exact: accept at `expiresAt - 1 ms` succeeds, and at `expiresAt` fails.
  - AC8 races via `Promise.all`.
  - The Privacy ACs with snapshot diffs.
  - Logger spy (AC10).
- **Schema and scope tests**: the CHECK constraints and the partial unique index (SQLSTATE `23514` and `23505`); `household_invite` passes 010's household-scope invariants; `SHARED_EXCLUDED` contains it with a comment. 010's upgrade-path monotonicity test covers the migration as is.
- **E2E**: none (012c).

## Out of scope
Screens and the fragment handling in the SPA (012c); visibility prefs and rename (012b); sending emails (the owner shares the link); MCP invite tools; leaving or removing a member and ownership transfer; more than 2 members (ADR-018: a later deliberate change of `HOUSEHOLD_MAX_MEMBERS` plus the `(household_id, role)` constraint); cleaning up old invite rows; a per-route rate limit.

## Risks / notes
- **pglite serializes connections**, so `Promise.all` races exercise ordering but not true concurrency. The lock order is what makes Neon safe; review it, don't just trust the tests.
- **Allowlist coupling**: `INVITE_EMAIL_NOT_ALLOWED` reads `config.allowedEmails`. If public sign-up ever comes (ADR-018), this check changes in that item.
- **The owner sees the invitee's email** in `GET`. That is the owner's own input, and the partner never sees it.
- **Owner steps**: approve this critical spec. There is no env change and no secret, and the migration is create-only.
