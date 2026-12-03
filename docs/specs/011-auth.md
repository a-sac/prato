---
id: 011
slug: auth
milestone: M1
critical: true         # auth (Better Auth), session cookies, CSRF, rate limiting, new auth tables; groundwork for MCP OAuth (013)
deps: [010a]
blocked_on: ""
---

# 011 — Auth server: Better Auth email+password, 2-email allowlist, sessions

The full item (server auth, session context and person link, sign-in/up screens) is about 1,300 changed lines, so it is split into three. **011** (this spec) covers the server: auth tables, Better Auth configuration, the allowlist, sessions, cookies, CSRF, rate limiting and the `/api/auth/*` mount. **011a** covers the session context for app routes (`requireSession` with an allowlist re-check, a same-origin guard for mutating `/api/*`, `person.user_id` nullable + unique as an expand-only change, `GET /api/me`, person privacy tests). **011b** covers the pt-PT Entrar / Criar conta screens, the auth client, the route guard with a safe `next`, and sign-out. 012 now depends on 011a and 011b. The split is recorded in `docs/backlog.md`.

## Goal
Only the two household members may ever hold an account, and every later item (012 scoping, 013 MCP OAuth) needs a trustworthy session. This item delivers a Better Auth instance on the existing Hono app and Drizzle `Db`, gated server-side by `ALLOWED_EMAILS`, with no user enumeration, DB-backed rate limiting that works on serverless, secure cookies and origin checks. It is set up so that 013 only adds plugins (`@better-auth/oauth-provider`, `@better-auth/mcp`, per ADR-003) and paths, with no rework.

## Acceptance criteria
- [ ] AC1 Config (pure). `parseAuthConfig(env)` in `server/auth/config.ts` returns `{ ok: true, config }` or `{ ok: false, reason: 'secret' | 'allowlist' | 'origin' }`. It never returns or logs env values.
  - `BETTER_AUTH_SECRET` must be ≥ 32 characters.
  - `ALLOWED_EMAILS` is comma-separated. Each entry is trimmed and lowercased, then deduplicated. The result must hold 1–2 entries, each matching a basic `local@domain.tld` shape. Any malformed entry rejects the whole list (fail closed).
  - Origins come from Vercel system env, so no `BETTER_AUTH_URL` is needed:
    - `VERCEL_ENV=production`: `baseURL = https://$VERCEL_PROJECT_PRODUCTION_URL`, trusted = [baseURL].
    - `preview`: `baseURL = https://$VERCEL_BRANCH_URL`, trusted = [baseURL, `https://$VERCEL_URL`].
    - Otherwise: `http://localhost:5173`.
    - A missing or non-hostname value gives `origin`.
- [ ] AC2 Unconfigured. Given `parseAuthConfig` fails, When any `/api/auth/*` request arrives, Then the response is 503 `{ error: "auth_unconfigured" }` and the reason code is logged once. `/api/health` keeps `status: "ok"` and gains `auth: "ok" | "unconfigured"`, with nothing else.
- [ ] AC3 Sign-up allowlist. Given allowlist {a, b}:
  - When `POST /api/auth/sign-up/email` is sent with `A@Example.COM ` (padded, mixed case), a valid name and password, Then it returns 200 with a session cookie, and `auth_user.email` is stored as `a@example.com`.
  - When it is sent with a non-allowlisted email, or with an allowlisted email that already has an account, Then both return the byte-identical 400 `{ code: "SIGN_UP_UNAVAILABLE" }` with no `Set-Cookie`, and no row is written.
- [ ] AC4 Validation first. Input validation runs before any allowlist or DB lookup:
  - email shape;
  - password 12–128 characters;
  - name 1–60 characters after trim, matching `person.display_name`.

  Failures give 400 `{ code: "INVALID_EMAIL" | "PASSWORD_TOO_SHORT" | "PASSWORD_TOO_LONG" | "INVALID_NAME" }`, and the code depends only on the request body.
- [ ] AC5 Sign-in. `POST /api/auth/sign-in/email` with an allowlisted email in any case and the right password returns 200 with a session cookie. An unknown email, a wrong password, and an email that has an account but was later removed from `ALLOWED_EMAILS` all return the byte-identical 401 `{ code: "INVALID_EMAIL_OR_PASSWORD" }` with no cookie.
- [ ] AC6 Timing. Every rejection path in AC3 and AC5 performs at least one password hash or verify, observed with an injected counting hasher, so a rejection costs about the same as a real attempt.
- [ ] AC7 Defence in depth. `databaseHooks.user.create.before` rejects any non-allowlisted email, even when called directly through `internalAdapter.createUser`. `databaseHooks.session.create.before` rejects sessions for users whose email is not currently allowlisted.
- [ ] AC8 Path allowlist. Only these `/api/auth/*` routes reach Better Auth: `POST sign-up/email`, `POST sign-in/email`, `POST sign-out`, `GET get-session`. Any other path or method returns JSON 404 `{ error: "not_found" }`, even with a valid cookie (for example `list-sessions`, `revoke-session(s)`, `update-user`, `change-email`, `change-password`, `delete-user`, `list-accounts`, `request-password-reset`, `reset-password`, `sign-in/social`, `verify-email`). `AUTH_PATHS` is the single exported list that 013 extends.
- [ ] AC9 Cookies. Given baseURL `https://prato.example`, the session cookie is `__Secure-prato.session_token` with `HttpOnly; Secure; SameSite=Lax; Path=/`, no `Domain`, and `Max-Age` = 30 days.
  - Sessions slide: `updateAge` is 1 day and `cookieCache` is off, so revocation is immediate.
  - `POST sign-out` deletes the `auth_session` row and clears the cookie.
  - Every auth response carries `cache-control: no-store`.
- [ ] AC10 CSRF.
  - `POST sign-in/email` or `sign-up/email` with `Origin: https://evil.example`, or with `Sec-Fetch-Site: cross-site` plus `Sec-Fetch-Mode: navigate`, returns 403, and no session is created.
  - `POST sign-out` with A's cookie and an untrusted `Origin` returns 403, and A's session still works.
  - No `/api/*` response has `Access-Control-Allow-Origin`.
- [ ] AC11 Rate limiting. `rateLimit` is always enabled, with `storage: "database"` (table `auth_rate_limit`) and keyed by `x-forwarded-for`, which Vercel overwrites. The rules are:
  - `/sign-in/email`: 5 per 60 s;
  - `/sign-up/email`: 3 per 3600 s;
  - everything else: 100 per 60 s.

  The 6th sign-in from IP 203.0.113.7 within 60 s returns 429 with `X-Retry-After`, while 203.0.113.8 is unaffected. A second `createAuth` on the same DB still limits that IP, which proves the limit holds across serverless instances. After the window passes (fake timers), sign-in succeeds again.
- [ ] Privacy:
  - Given A and B signed up, When `GET get-session` is sent with A's cookie, Then the body has A's user and session only; B's id, email, name and session token appear nowhere in it.
  - No cookie, a tampered cookie (one changed character), or a cookie carrying B's token with A's signature all return `null`.
  - After A signs out, A's cookie gives `null` while B's session row and cookie still work.
  - No auth response anywhere contains a `password` key or a password hash.
  - Our code logs only codes, never emails, names, tokens or IPs. A spy on the logger during AC3–AC5 shows none of these strings. Better Auth's logger level is `error` and telemetry is off.
  - Fixtures are synthetic (`a@example.com`, `b@example.com`, "Pessoa A", "Pessoa B").
- [ ] pt-PT copy / a11y: N/A. There is no UI. Error codes are stable English identifiers; 011b maps them to catalog strings.
- [ ] Token budget (if MCP): N/A.

## Design
- **Domain (pure)**: none. Auth is a server concern. `config.ts` is pure and env is passed in; only `server/vercel.ts` and `server/dev.ts` touch `process.env` (002 rule).
- **Auth** (`apps/app/server/auth/`):
  - `auth.ts`: `createAuth(db: Db, config: AuthConfig, opts?: { password?: { hash, verify } })` returns `betterAuth({ ... })` with these options:
    - `database: drizzleAdapter(db, { provider: 'pg', schema })`, `basePath: '/api/auth'`, `baseURL`, `trustedOrigins`, `secret`.
    - `emailAndPassword: { enabled: true, minPasswordLength: 12, maxPasswordLength: 128, autoSignIn: true, requireEmailVerification: false }`.
    - `session: { expiresIn: 30d, updateAge: 1d }`.
    - `advanced: { cookiePrefix: 'prato', database: { generateId: 'uuid' }, ipAddress: { ipAddressHeaders: ['x-forwarded-for'] } }`.
    - Model names: `auth_user`, `auth_session`, `auth_account`, `auth_verification`, plus `rateLimit.modelName: 'auth_rate_limit'`. The prefix avoids the reserved word `user` and groups 013's `oauth_*` tables.
    - `rateLimit` as in AC11, `telemetry: { enabled: false }`, `logger: { level: 'error' }`, `plugins: []` (013 appends).
    - `hooks.before` on the two email endpoints: validate (AC4), normalize `body.email` (trim + lowercase) by returning the modified context, then check the allowlist. On a miss it calls `ctx.context.password.hash(body.password)` and throws the public error.
    - `databaseHooks` as in AC7.
  - `http.ts`:
    - `AUTH_PATHS`, the method + path allowlist.
    - `publicAuthError(path, status, code)`, pure: it maps every non-validation 4xx except 403 and 429 to `SIGN_UP_UNAVAILABLE` (400) or `INVALID_EMAIL_OR_PASSWORD` (401) with a `{ code }`-only body, dropping `message`.
    - `mountAuth(app, auth | null)`: the 404/503 gate, then `auth.handler(c.req.raw)`, then error normalization and `no-store`.
  - `config.ts`: AC1 types and `parseAuthConfig`.
- **API**:
  - `createApp({ commit, db, auth })` (010a's shape plus `auth: AuthConfig | null`) builds `createAuth` once per instance and mounts it. `/api/health` adds `auth`.
  - Health must stay `status: "ok"` without auth env, so the 002 build smoke still passes.
- **DB**:
  - `server/db/auth-schema.ts` is generated by the pinned Better Auth CLI (`pnpm --filter @prato/app auth:schema`). It holds uuid ids, snake_case columns, `user_id uuid NOT NULL` FKs `ON DELETE CASCADE`, and a unique `auth_user.email`. It is re-exported from `schema.ts`.
  - Migration `--name auth` (generated) is create-only, so it lints clean under 010's rules with no rule change.
  - `TABLE_SCOPE` gains scope `'user'` for `auth_session` and `auth_account`. `auth_user`, `auth_verification` and `auth_rate_limit` are `system`, with commented reasons ("identity, read only by Better Auth"; "unused until email flows"; "per-IP counters").
- **UI**: none (011b).
- **ADR** (next free number, lands in this PR):
  - Better Auth core setup: `auth_` table prefix and uuid ids; 30-day sliding sessions without a cookie cache; password 12–128 with default scrypt.
  - DB rate-limit storage and rules; the HTTP path allowlist; `{ code }`-only public errors with validation first.
  - Origins derived from Vercel system env; telemetry off.
  - No email verification or password reset (no email provider, zero cost).
  - Sign-up is first come within the allowlist and closes in practice once both emails exist.
  - New dependencies: `better-auth` (pinned latest stable 1.x) and the Better Auth CLI (dev, pinned).
- **Files** (about 590 lines; generated `auth-schema.ts`, migration SQL/snapshot and the lockfile excluded):
  - `apps/app/package.json`.
  - `server/auth/{config,auth,http}.ts` and `server/auth/test/harness.ts`. The harness (`createTestAuthApp(db, overrides)`) uses pglite, the synthetic secret `'x'.repeat(32)`, `https://prato.example` and a counting hasher.
  - `server/auth/{config,http,auth.contract,session-privacy,schema-parity}.test.ts`.
  - `server/db/{auth-schema,schema,scope}.ts`, `server/db/scope.test.ts`, `server/db/migrations/**` (generated).
  - `server/{app,app.test,vercel,dev}.ts`.
  - Docs: `decisions.md`, `domain-model.md` (auth tables, `'user'` scope), `RUNBOOK.md` (auth env vars, sign up both accounts promptly), `backlog.md`, `progress.md`.

## Test plan
- **Property tests** (fast-check, seeded, ≥ 200 runs, `config.test.ts` / `http.test.ts`):
  - For any allowlist, membership is invariant under case changes and surrounding whitespace on both sides.
  - The parsed list never exceeds 2 entries.
  - Injecting one malformed entry anywhere gives `allowlist`.
  - No `reason` or error string contains any input value.
  - The AC4 validation outcome is identical for any two allowlists and DB states.
  - Any path or method outside `AUTH_PATHS` gives 404.
  - `publicAuthError` never emits `message`, never emits a code outside the public set, and is identical for USER_ALREADY_EXISTS-family and allowlist misses.
- **Contract tests (pglite, through `app.request()`)**:
  - `auth.contract.test.ts` covers AC2–AC11, comparing status, headers and bodies exactly for the enumeration cases.
  - `session-privacy.test.ts` covers the Privacy AC with A and B in one household fixture. It checks that B's DB rows are unchanged after every request A makes.
  - `schema-parity.test.ts`: every field from Better Auth's `getAuthTables(options)` exists as a column in `auth-schema.ts`. This catches Dependabot upgrades that need a regenerated schema.
  - `scope.test.ts` covers the `'user'` scope invariant: `user_id uuid NOT NULL` with an FK to `auth_user.id ON DELETE CASCADE`.
  - 010's upgrade-path monotonicity test covers the new migration as is.
- **Manual (PR)**: `pnpm check`, the `db migrations` job, and after merge `/api/health` on the develop preview shows `auth: "ok"` (owner, behind Deployment Protection).
- **E2E**: none (011b).

## Out of scope
- 011a: `requireSession`, app-route origin guard, `person.user_id` with its lint refinement, `GET /api/me`, the allowlist re-check on existing sessions.
- 011b: all UI and the auth client.
- 012: households and invites.
- 013: OAuth provider, JWKS and consent.
- Password reset, email verification, change password, passkeys, social sign-in, account lockout per email, cleanup of expired rate-limit rows.

## Risks / notes
- **Account takeover window**: whoever signs up first with an allowlisted email owns it. Previews sit behind Deployment Protection. Both members should sign up as soon as 011b is on the develop preview, and again right after the first production deploy.
- **Removing an email from `ALLOWED_EMAILS`** blocks new sessions now. Existing sessions are only cut off by 011a's re-check; `get-session` still answers until then.
- **Better Auth API drift** (hook return shape, error codes, CLI name or output): the ACs specify behaviour, not internals. Adapt the code and keep the tests. If a before hook cannot rewrite `body.email`, normalize in `mountAuth` before calling the handler.
- **Bundling**: esbuild must bundle `better-auth` with no `external` (002). If an optional dialect import breaks the bundle, alias it to an empty module and record why in the ADR.
- **Rate limiting is per IP only**: 5 attempts/min/IP, with 12+ character passwords. A distributed online guess is still slow. Per-account lockout is deferred on purpose (it would let anyone lock the owner out).
- **013 path**: keep `baseURL` static per environment, since the OAuth issuer and `aud` derive from it. 013 adds plugin tables via the CLI and extends `AUTH_PATHS`. The token and registration endpoints are server-to-server without `Origin`, which Better Auth's checks already allow, and 011a's guard must exempt them.
