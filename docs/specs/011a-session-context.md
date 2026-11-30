---
id: 011a
slug: session-context
milestone: M1
critical: true         # session middleware for every app route, CSRF origin guard, person ↔ auth user link (privacy boundary), migration-lint policy change
deps: [011]
blocked_on: ""
---

# 011a — Session context: `requireSession`, same-origin guard, `person.user_id`, `GET /api/me`

Split from 011 (see `docs/specs/011-auth.md`, approved in ADR-019). 011 delivers Better Auth and `/api/auth/*`. This item turns a session cookie into a trusted request context for app routes, which 012's `requireScope` and every later route builds on. 011b (UI) and 012 depend on it.

## Goal
App routes need one way to learn who is calling, and it must be impossible to get wrong: the user comes only from a valid session, a user removed from `ALLOWED_EMAILS` is cut off at once, and no cross-site page can trigger a mutation with the user's cookie. The person row must link to its auth user so that 012 can resolve a `Scope`. `GET /api/me` gives the SPA (011b) its "who am I" call. Isolation between A and B is proven on pglite.

## Acceptance criteria
Fixtures: 011's harness (`createTestAuthApp`, `https://prato.example`, allowlist {`a@example.com`, `b@example.com`}) plus `seedHouseholds` with persons linked to users (synthetic only).

- [ ] AC1 Session. `requireSession(auth, config)` (`server/http/session.ts`) runs on every non-public `/api` route.
  - With a valid cookie, it sets `c.var.user` to exactly `{ id, email, name }`: no `emailVerified`, `image`, timestamps or session fields. Downstream code reads only this.
  - With no cookie, an expired, tampered or signed-out cookie, it returns 401 `{ error: "unauthenticated" }` with `cache-control: no-store`. The body is byte-identical in every case.
  - When auth is unconfigured (`auth === null`), it returns 503 `{ error: "auth_unconfigured" }` (011 AC2) and touches no DB.
  - With a fake clock past 011's `updateAge` (1 day), a request returns 200 and forwards Better Auth's refreshed `Set-Cookie` (sliding session), and `auth_session.expires_at` moves forward.
- [ ] AC2 Allowlist re-check. Given A has a session, When `ALLOWED_EMAILS` no longer contains A (a new app instance on the same DB with config {b}), Then A's next request gets the AC1 401, every `auth_session` row of A is deleted, and the response expires the session cookie. Afterwards `GET /api/auth/get-session` with A's old cookie returns `null`. B's session is unaffected. Membership uses 011's allowlist helper from `server/auth/config.ts` (case and whitespace insensitive). It is not reimplemented. Only the code `session_revoked_not_allowlisted` is logged.
- [ ] AC3 Identity only from the session. With A's cookie, adding `?userId=<B>`, `x-user-id: <B>`, `x-person-id: <personB>` or a body `userId` changes nothing: the response is byte-identical to the request without them.
- [ ] AC4 Same-origin guard. `originGuard(config)` (`server/http/origin.ts`) is mounted on `/api/*` **before** the auth mount, so it also covers `/api/auth/*`. It runs before any session or DB access.
  - Safe methods (exactly `GET`, `HEAD`, `OPTIONS`) always pass.
  - Any other method passes only when `Origin` is present and string-equal to an entry in `config.trustedOrigins`, **and** `Sec-Fetch-Site`, if present, is `same-origin`.
  - A missing `Origin`, `Origin: null`, another scheme, port, subdomain or a trailing slash gives 403 `{ error: "forbidden_origin" }` with `no-store`, and nothing is written.
  - `ORIGIN_EXEMPT` (exact method + path, empty now) is the only bypass. 013 adds `POST /api/auth/oauth2/{token,register,revoke}`. Encoded or trailing-slash variants of an exempt path are not exempt.
  - When auth is unconfigured, unsafe methods get 503 `{ error: "auth_unconfigured" }`, which keeps 011 AC2 and fails closed.
  - 011's AC10 tests stay green. Untrusted origins still get 403 and no session is created.
- [ ] AC5 Deny by default. A route-coverage test walks `app.routes`. Every `/api` route outside `PUBLIC_ROUTES` (`GET /api/health` and the 011 `/api/auth/*` mount) returns the AC1 401 with no cookie, and every unsafe one also returns 403 with a cookie and a foreign `Origin`. A new route that forgets `requireSession` fails CI.
- [ ] AC6 Person link (DB). `person.user_id uuid NULL` with:
  - `person_user_id_key UNIQUE (user_id)`, so a user has at most one person and therefore one household. Many `NULL`s are allowed.
  - `person_user_id_fkey` → `auth_user(id) ON DELETE RESTRICT`. Deleting a linked auth user fails with `23001`; 066 defines explicit deletion.
  - The generated migration `--name person_user_link` holds exactly `ADD COLUMN` (nullable, no default) plus these two `ADD CONSTRAINT`s, and lints clean only thanks to AC7.
  - On pglite: a second person with the same `user_id` gives `23505`, an unknown `user_id` gives `23503`, and two unlinked persons coexist. 010's upgrade-path monotonicity test passes with seeded rows (all existing rows keep `user_id = NULL`).
- [ ] AC7 Lint refinement (`scripts/check-migrations.ts`). An `ALTER TABLE t ADD CONSTRAINT … UNIQUE (cols)` or `… FOREIGN KEY (cols) REFERENCES …` on an existing table is **not** `constraintOnExisting` iff:
  - the statement has that single clause;
  - every column in `cols` was added to `t` by an **earlier statement in the same file**, through an `ADD COLUMN` clause with no `NOT NULL`, `DEFAULT`, `GENERATED`, `IDENTITY`, `PRIMARY KEY` or inline constraint.

  Such a column is all `NULL`, so these constraints cannot fail at deploy time or reject old code's writes. `CHECK`, `PRIMARY KEY`, `EXCLUDE` and `CREATE UNIQUE INDEX` on existing tables stay `constraintOnExisting`. Every other rule is unchanged.
- [ ] AC8 `GET /api/me` (behind `requireSession`) returns 200 `{ user: { id, email, name }, person: { id, displayName } | null }` with `no-store`. `person` comes from `readMe(db, userId)` (`server/db/me.ts`, one query on `person.user_id`). 012 extends this same function with `household` (012 AC9). It is not a parallel lookup.
- [ ] Privacy (pglite, A and B in H1, C in H2):
  - C signs up through a second harness instance with allowlist {`c@example.com`} on the same DB. That is valid because households are the tenant boundary (ADR-018).
  - A's `/api/me` holds only A's user and `personA`. B's and C's ids, emails, names, display names and session tokens appear nowhere in the body, as a serialized-string search shows. The same holds for B and C mirrored.
  - A DB snapshot diff after each of A's requests shows B's and C's `person`, `nutrition_profile`, `auth_user` and `auth_session` rows unchanged.
  - The AC2 revocation of A deletes only A's sessions.
  - A logger spy across AC1–AC4 and AC8 shows no email, name, cookie, token, IP or `Origin` value.
  - No code path assumes exactly two users or one household. The allowlist size and household count come from config and data.
- [ ] pt-PT copy / a11y: N/A. There is no UI; 011b maps `401` to the Entrar redirect and `forbidden_origin` to a generic error string.
- [ ] Token budget (if MCP): N/A. `/mcp` (013b) uses bearer auth and lives outside `/api`, so the guard does not apply to it.

## Design
- **Domain (pure)**: none. Sessions and origins are transport concerns.
- **`server/http/origin.ts`** (~50 lines):
  - The pure `checkOrigin({ method, path, origin, secFetchSite }, trustedOrigins, exempt): 'ok' | 'forbidden'`, and `ORIGIN_EXEMPT`.
  - The `originGuard(config: AuthConfig | null)` middleware.
- **`server/http/session.ts`** (~70 lines):
  - `type SessionUser = Readonly<{ id: string; email: string; name: string }>` and `SessionVariables = { user: SessionUser }`.
  - `requireSession(auth, config)` calls `auth.api.getSession({ headers, returnHeaders: true })`, copies the returned `Set-Cookie`, runs the allowlist re-check (revoking through `(await auth.$context).internalAdapter.deleteSessions(userId)` and the cookie-expiry helper), then projects the user to `SessionUser`.
  - `PUBLIC_ROUTES` is exported for AC5.
- **`server/routes/me.ts`**: `meRoutes({ readMe })` receives the bound function and never imports `db`, which already satisfies 012 AC7's boundary. `server/db/me.ts` holds `readMe`.
- **`server/app.ts`** mounts, in order: `originGuard`, then `/api/health`, then `mountAuth` (011), then `requireSession` and the `/me` routes. It keeps 010a/011's `createApp({ commit, db, auth })` shape. `auth` is built once per instance, as in 011.
- **DB**:
  - `schema.ts`: `person.userId` with the named FK and unique constraint. It imports `authUser` from `auth-schema.ts` (011).
  - Migration `pnpm db:generate --name person_user_link` (generated, append-only).
  - `TABLE_SCOPE` is unchanged (`person` stays `household`). If 011's `'user'` scope invariant flags any `user_id` column, `person.user_id` gets a commented exception: "identity link, nullable, RESTRICT; never projected (012 AC5)".
  - `test/fixtures.ts`: `seedHouseholds(db, { users? })` optionally sets `user_id` for A, B and C.
- **UI**: none (011b).
- **Files** (~520 lines; generated SQL and snapshot excluded):
  - `server/http/{origin,session}.ts`, `server/routes/me.ts`, `server/db/{me,schema}.ts`, `server/db/test/fixtures.ts`, `server/app.ts`, `scripts/check-migrations.ts`, `server/db/migrations/**`.
  - Tests: `server/http/origin.test.ts`, `server/http/session.contract.test.ts`, `server/http/route-coverage.test.ts`, `server/routes/me.privacy.test.ts`, `server/db/schema.test.ts`, `scripts/check-migrations.test.ts`, `server/app.test.ts`.
  - Docs: `decisions.md` (the ADR below, ADR-044), `domain-model.md` (`person.user_id`), `backlog.md`, `progress.md`.

### Proposed ADR — Session context, origin guard and person link
- **Decision**:
  - App routes get the caller only from `requireSession` as `c.var.user = { id, email, name }`. A user no longer in `ALLOWED_EMAILS` has all their sessions revoked on their next request.
  - Every unsafe `/api/*` request, including `/api/auth/*`, needs a trusted exact `Origin` (and `Sec-Fetch-Site: same-origin` when it is sent). Exemptions are an exact list that only a spec can extend.
  - Deny by default: a route-coverage test requires a session on every non-public `/api` route.
  - `person.user_id` is nullable, unique and `ON DELETE RESTRICT`. A user belongs to at most one household, and households stay the tenant boundary (ADR-018).
  - This narrows ADR-023's lint: `UNIQUE`/`FOREIGN KEY` constraints on columns added nullable with no default earlier in the same file are expand-only.
  - No new dependency.
- **Why**: identity from one place, CSRF defence that does not depend on SameSite alone, an immediate cut-off for removed members, and a link that 012 can trust without data loss on an accidental user delete.
- **Alternatives**: CSRF tokens (unneeded for a same-origin SPA with an `Origin` check); `ON DELETE CASCADE` (an auth-row delete would silently erase health data) or `SET NULL` (orphaned person rows that occupy a household role); reject-only re-check (stale sessions remain usable on `get-session`).

## Test plan
- **Property tests** (fast-check, seeded, ≥ 200 runs):
  - O1: a safe method always gives `ok`.
  - O2: an unsafe method gives `ok` iff the path is exactly in `exempt`, or the origin is exactly in `trusted` and `secFetchSite ∈ {absent, 'same-origin'}`.
  - O3: mutations of a trusted origin (case of scheme, port, trailing `/`, a subdomain prefix, userinfo, `null`) are forbidden.
  - O4: random method strings (including lowercase `post`) other than the 3 safe ones are guarded.
  - L6: fresh nullable column plus `UNIQUE`/`FK` on a random existing table lints clean.
  - L7: any of a default, `NOT NULL`, the column added in an earlier file, the constraint placed before the `ADD COLUMN`, a mixed column list, or a `CHECK`/`PRIMARY KEY`/unique index yields exactly one `constraintOnExisting`.
  - 010's L1–L3 stay green.
- **Contract tests (pglite through `app.request()`)**:
  - `session.contract.test.ts`: AC1–AC4, including the fake-clock refresh and the instance switch for the re-check.
  - `route-coverage.test.ts`: AC5.
  - `me.privacy.test.ts`: AC8 and every Privacy bullet, with snapshot diffs and the logger spy.
  - `schema.test.ts`: the AC6 SQLSTATEs (`23505`, `23503`, `23001`).
  - `migrations.test.ts`: the upgrade path, unchanged.
- **CI**: the `db migrations` job lints `person_user_link` clean, and the PR description shows a throwaway `ADD COLUMN … DEFAULT` + `UNIQUE` failing locally.
- **E2E**: none (011b).

## Out of scope
- Screens and the auth client (011b); households, `resolveScope`, `scopedDb` and the import-boundary lint (012); `/mcp` bearer auth (013b).
- Making `user_id` NOT NULL (a later contract migration with its own critical spec); account deletion and export (066); CORS (none).

## Risks / notes
- **Better Auth API drift**: `returnHeaders` and `internalAdapter.deleteSessions` may be renamed. Keep the AC behaviour and adapt the calls. Never read `auth_session` directly from routes.
- **Local and e2e origins**: the guard trusts only 011's `trustedOrigins` (`http://localhost:5173` locally). If 003's built-output server runs on another port, 011b's e2e must use that origin through config. The guard must never get a wildcard.
- **Write on a GET**: the AC2 revocation deletes rows during a safe request. That is deliberate and idempotent, and touches only the caller's own sessions.
- **Owner steps**: none beyond approving this critical spec. The migration is expand-only, and there is no env change or secret.
