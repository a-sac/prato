---
id: 011c
slug: auth-e2e-harness
milestone: M1
critical: true         # second API entry point with seeded credentials and a public secret; real auth, origin guard and rate limits under test; must never ship
deps: [011a]
blocked_on: ""
---

# 011c — E2E and dev auth harness (synthetic in-process API)

Owner-approved (issue #27, ADR-031). The design was settled in `docs/specs/011b-sign-in-screens.md` ("Decided for 011c"); this spec extracts it and reopens nothing. Order: 011a → **011c** → 011b → 011d.

## Goal
011b and 011d need browser tests against real sign-in, real sessions, the real origin guard and the real rate limits, and CI has no database and no secrets. This item gives Playwright and `pnpm dev` an in-process API: the unchanged `createApp` on an in-memory PGlite, with three synthetic allowlisted users (A and B registered, C left unregistered for 011d's sign-up journey). It works offline, starts fresh on every run, and can never reach `.vercel/output`: the build fails if it is bundled.

## Acceptance criteria
- [ ] AC1 — Synthetic API. Given `createSyntheticApi({ origin, migrationsFolder })` (`server/synthetic.ts`), When it resolves, Then it returns a `createApp({ commit: 'e2e', db, auth })` instance where:
  - `db` is a fresh PGlite with every committed migration applied (`createTestDb({ migrationsFolder })`).
  - `auth` is a literal `AuthConfig` (not `parseAuthConfig`, which caps the allowlist at 2, and no `process.env` read): the synthetic secret (≥ 32 chars, contains `SYNTHETIC_MARKER`), `baseURL` = `origin`, `trustedOrigins` = `[origin]`, allowlist exactly `a@example.com`, `b@example.com`, `c@example.com`.
  - "Pessoa A" and "Pessoa B" are registered through `auth.api.signUpEmail` on a `createAuth(db, config)` instance (011's hooks and default scrypt; no direct `auth_*` inserts). C has no account. No household or person rows are seeded (012 extends the seed when it needs them).
  - `GET /api/health` returns `db: "ok"`, `auth: "ok"`.
  - `origin` must be `http://localhost:<port>` or `http://127.0.0.1:<port>`; anything else throws before a DB is created.
- [ ] AC2 — Real auth, nothing relaxed. Given the synthetic API at origin `O`, Then:
  - Sign-in as A or B with `Origin: O` returns 200 and an `HttpOnly; SameSite=Lax` session cookie; `GET /api/me` with it returns that user only.
  - Sign-in as C returns 401 `INVALID_EMAIL_OR_PASSWORD`; sign-up as C succeeds; sign-up as `d@example.com` returns 400 `SIGN_UP_UNAVAILABLE`.
  - A POST with any other `Origin` (including `localhost` vs `127.0.0.1`, or another port) or none returns 403 (011a AC4). The guard never gets a wildcard.
  - 011's rate limits are unchanged: the 6th wrong sign-in from one `x-forwarded-for` within 60 s returns 429 `TOO_MANY_REQUESTS`.
  - No `authOptions` test seam is passed: the fast counting hasher is not used.
- [ ] AC3 — Output server. Given `pnpm build`, When `node scripts/serve-output.ts --port 4173 --api synthetic` runs, Then:
  - If `VERCEL` is set, it exits non-zero before bundling or listening. An unknown `--api` value also exits non-zero.
  - It esbuild-bundles `server/synthetic.ts` to `apps/app/.e2e/api.mjs` (`@electric-sql/pglite` external, 003's ESM `require` banner), imports it, calls `createSyntheticApi({ origin: 'http://127.0.0.1:4173', migrationsFolder })` with the absolute path of `server/db/migrations`, and uses `getRequestListener(app.fetch)` in place of the function listener.
  - It listens (127.0.0.1 only) after the seed has finished, so `/api/health` answering means A and B exist.
  - Static files, routing and merged headers still come from `.vercel/output` (CSP and the rest of 003 AC1–AC2 unchanged).
  - Without `--api`, behaviour is exactly as before (the bundled function, `db: "unconfigured"`).
- [ ] AC4 — Playwright wiring. Given no `E2E_BASE_URL`, Then:
  - `webServer` runs the AC3 command with `reuseExistingServer: false`, so every run gets a fresh DB.
  - A `setup` project (`e2e/auth.setup.ts`) signs A and B in through `POST /api/auth/sign-in/email` with `Origin` = `baseURL` and writes `e2e/.auth/a.json` and `e2e/.auth/b.json`. `mobile-360`, `mobile-360-webkit` and `desktop` depend on it.
  - Given `E2E_BASE_URL` is set (preview), Then there is no `webServer` and no `setup` project, and harness-only tests are skipped.
  - Every existing 003 spec stays green unchanged (routes are not guarded until 011b).
- [ ] AC5 — Per-test client IP. Given a local run, Then an auto fixture in `e2e/fixtures.ts` adds `x-forwarded-for: testIp(testInfo.testId, testInfo.retry)` to every request of the test (browser context and the `request` fixture; the setup project included):
  - `testIp` (pure, `e2e/ip.ts`) hashes its input into `10.x.y.z`. It is deterministic, and a retry gets a new address, so it starts with empty buckets.
  - With `E2E_BASE_URL` the header is not added (Vercel overwrites it anyway) and the preview bypass headers are kept.
  - Rate limits stay on: in one test the 6th wrong sign-in returns 429, while a request in that same test with another `x-forwarded-for` returns 401.
- [ ] AC6 — Dev server. Given `pnpm dev` with no network, no `.env` and no `DATABASE_URL`, Then `server/dev.ts` default-exports `await createSyntheticApi({ origin: 'http://localhost:5173', migrationsFolder })`: `/api/health` shows `db: "ok"`, `auth: "ok"`, and A and B can sign in from `http://localhost:5173`. `server/dev.ts` reads no env.
- [ ] AC7 — Never shipped.
  - `smoke-output.ts` fails the build when `functions/api.func/index.mjs` contains `pglite` (any case) or `SYNTHETIC_MARKER`. The check is the pure `bundleLeaks(source, markers): string[]` in `scripts/vercel-output.ts`.
  - The esbuild metafile for `server/vercel.ts` has no input matching `server/synthetic.ts`, `/test/`, `apps/app/e2e/` or `pglite`.
  - The fast sha256 hasher stays where it is, in `server/auth/test/harness.ts`. CodeQL flags it and that is accepted only because it is test-only. The metafile for `server/synthetic.ts` has no input under `server/auth/test/`, and `harness.ts` is imported only by `*.test.ts` files (a source-scan test). It is not moved, copied or re-exported.
  - `apps/app/.e2e/` and `apps/app/e2e/.auth/` are gitignored and ESLint-ignored.
- [ ] Privacy:
  - Every user is synthetic ("Pessoa A/B/C", `@example.com`). Passwords are low-entropy constants in `e2e/users.ts`. Nothing reads `data/`, `.env*` or a real database.
  - With A's storage state, the `/api/me` body contains none of B's or C's ids, emails or names (serialized-string search), and the same holds mirrored for B. Signed out, it is 401.
  - The seed and the server log no email, name, password, cookie or IP: one fixed "ready" line only.
  - Storage-state files hold only a synthetic session of an in-memory DB that dies with the server.
- [ ] pt-PT copy / a11y: N/A. No UI and no catalog strings. "Pessoa A/B/C" are fixture data, never UI copy.
- [ ] Token budget (if MCP): N/A. No tool changes; `token-budget.test.ts` stays green.

## Design
- **Domain (pure)**: none. This is test and dev tooling in `apps/app`.
- **API / MCP**: no route or contract change. `createApp` keeps its 011a shape; the harness only builds it with a different `db` and `auth`.
  - `server/synthetic.ts` (~60 lines): `createSyntheticApi(opts): Promise<ReturnType<typeof createApp>>`. Imports `createApp`, `createAuth`, `createTestDb` (`server/db/test/pglite.ts`) and `e2e/users.ts`. It never imports `server/auth/test/harness.ts`.
  - `e2e/users.ts` (no imports, so Node scripts and the bundle can both load it): `USER_A`, `USER_B`, `USER_C` as `{ name, email, password }` (passwords ≥ 12 chars), `SYNTHETIC_MARKER` and `SYNTHETIC_SECRET`. The path is already CodeQL-ignored (`apps/app/e2e/**`).
  - `server/db/test/pglite.ts`: `createTestDb(opts?: { migrationsFolder?: string })`. The default is unchanged; the bundle needs the explicit folder because `import.meta.url` moves.
  - `server/dev.ts`: AC6.
- **DB**: no schema change and no migration. PGlite stays a devDependency.
- **UI**: none.
- **Scripts**:
  - `scripts/serve-output.ts`: pure `parseArgs(argv, env): { port; api: 'function' | 'synthetic' } | { error }` plus the AC3 branch in `main()`.
  - `scripts/vercel-output.ts`: `bundleLeaks`. `scripts/smoke-output.ts`: call it on the function bundle.
- **Playwright**: `playwright.config.ts` (AC4), `e2e/auth.setup.ts`, `e2e/ip.ts`, `e2e/fixtures.ts` (AC5 fixture; `ROUTES` untouched), `e2e/harness.spec.ts`.
- **Files** (~330 changed lines): the above, plus `.gitignore`, `eslint.config.js` (ignore `**/.e2e/**`), tests `server/synthetic.test.ts`, `scripts/serve-output.test.ts`, `scripts/vercel-output.test.ts`. Docs: `RUNBOOK.md` (e2e now starts the synthetic API; `pnpm dev` users and where their passwords live), `decisions.md` (record the harness bullet of 011b's proposed ADR under the next free number, citing ADR-031), `backlog.md`, `progress.md`.
- No new dependency (`esbuild`, `@electric-sql/pglite`, `@hono/node-server` and `@playwright/test` are already installed).

## Test plan
- **Property tests** (fast-check, seeded):
  - `testIp`: for any string and retry ≥ 0 the result matches `10.a.b.c` with each octet in 0–255, and equal inputs give equal outputs.
  - `bundleLeaks`: empty iff the source contains no marker in any case; any marker inserted at any position in a random string is reported.
  - `parseArgs`: `api` is `synthetic` only for exactly `--api synthetic`; with `VERCEL` set and `synthetic` it is always an error.
- **Contract tests** (Vitest node project, `app.request()`):
  - `server/synthetic.test.ts`: AC1 and AC2 at `http://localhost:5173`, the loopback-only origin check, the cookie attributes, and the logger spy from the Privacy bullet.
  - `scripts/vercel-output.test.ts`: the two metafile assertions of AC7 (`build({ write: false, metafile: true })`), the `harness.ts` importer scan, and `bundleLeaks` going red on synthetic input.
  - `scripts/serve-output.test.ts`: `parseArgs` cases; 003's existing cases unchanged.
- **E2E** (`e2e/harness.spec.ts`, three projects, skipped with `E2E_BASE_URL`):
  - `/api/health` gives `auth: "ok"`, `db: "ok"`.
  - `/api/me` with A's state returns A only; with B's state B only; signed out 401.
  - The AC5 rate-limit pair.
  - A POST sign-in with `Origin: http://localhost:4173` is 403.
- **Manual (PR description)**:
  - `pnpm dev` with the network off: a sign-in as A answers 200.
  - A throwaway `import './synthetic.ts'` in `server/vercel.ts` makes `pnpm build` fail at the smoke step (not committed).
  - `VERCEL=1 node scripts/serve-output.ts --api synthetic` exits non-zero.

## Out of scope
- Sign-in and sign-up screens, the `_app` guard, the `ROUTES` `{ auth, nav }` columns and using A's storage state on app routes (011b).
- Criar conta, sign-out and the two-user journey (011d). Household and person seed data (012, 012c).
- Changing 011's test harness, the rate limits, the allowlist cap in `parseAuthConfig`, or any CodeQL path ignore.
- A synthetic API on previews or production: those use real Neon and real env.

## Risks / notes
- **Cookie name on http**: Better Auth adds `__Secure-` and `Secure` only when `baseURL` is https. On the harness origins the cookie is `prato.session_token` without `Secure`, which is what lets WebKit store it on `http://127.0.0.1`. E2E must find it by the `session_token` suffix and assert `httpOnly`, never hard-code 011's `COOKIE_NAME`.
- **The secret and passwords are public by design.** Safety rests on AC7, the `VERCEL` refusal, the loopback-only origin and `serve-output.ts` binding to 127.0.0.1. Never run Vite with `--host` and expect privacy.
- **Shared sessions**: every project reuses A's and B's stored sessions. A test that signs out must sign in itself first (011d), or it revokes the session for parallel tests.
- **No IP means one bucket**: without `x-forwarded-for`, Better Auth uses one shared per-path bucket. That is why the setup project also goes through the AC5 fixture. In `pnpm dev` the browser sends no such header, so the whole machine shares 5 sign-ins per minute; restart the dev server to reset.
- **Dev reloads**: editing a server file reloads `server/dev.ts`, which builds a new DB (2–3 s plus two scrypt hashes) and drops sessions. If Vite tries to bundle PGlite, add it to `ssr.external`.
- **Start-up time**: PGlite boot, migrations and two sign-ups must fit Playwright's `webServer` timeout (60 s default). If CI gets close, raise the timeout; do not swap in the fast hasher.
- **Emulator fidelity**: only the listener changes. 003 AC2's route contract still describes what Vercel serves, and the preview job remains the cross-check against the real function.


## Note from 011a (2026-11-30)
- `e2e/headers.spec.ts` AC7 accepts 401 or 503 for an anonymous unknown `/api` path, because the plain e2e server has no auth configured (011a fails closed with 503). Once the synthetic harness configures auth, tighten it to exactly 401.
