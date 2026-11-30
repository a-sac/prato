---
id: 010a
slug: db-neon
milestone: M1
critical: true         # first migrations applied to a real database (production), deploy guard, DB credentials at build/runtime
deps: [010]
blocked_on: ""
---

# 010a — DB on Neon: runtime client, `db` in `/api/health`, guarded `db:migrate` in the Vercel build, `fra1`

Split from 010 (see `docs/specs/010-db-core-schema.md`). The apply strategy and guard come from 010 and ADR-023, and the owner approved them in ADR-018. The runtime driver follows ADR-024. This spec adds no product behaviour.

## Goal
011 and every later item need a live Postgres. This item connects the deployed API to Neon (Frankfurt, through the Vercel Marketplace integration). It reports DB reachability and schema currency in `/api/health`, with no error text. It applies committed migrations only from the Vercel build: production on `main`, the `preview/develop` Neon branch on `develop`. A `deploy_target` guard stops a preview from migrating production, and stops production from migrating a preview branch. Local runs, CI and every test stay offline and hold no credentials.

## Acceptance criteria
- [ ] AC1 Runtime client. `createDbFromEnv(env)` reads only `DATABASE_URL` (the integration's pooled URL), through the pure `parseDbUrl` in `server/db/env.ts`.
  - **Unconfigured.** If the URL is missing, or its scheme is not `postgres:`/`postgresql:`, it returns `null`. It never throws and never reads `.env*`.
  - **Configured.** Otherwise it returns `{ db, pool }`:
    - a `pg` `Pool` with `max: 5` and `connectionTimeoutMillis: 5000`, an `error` listener that logs the fixed code `db_pool_error`, and `attachDatabasePool(pool)` (Fluid compute);
    - `db` is `drizzle({ client: pool, schema })` from `drizzle-orm/node-postgres`, typed as the existing `Db`;
    - `sslmode` is always rewritten to `verify-full`, so TLS is verified whatever the URL says.
- [ ] AC2 App wiring.
  - `createApp({ commit, db, now? })` takes `db: Db | null` and an optional clock `now` (defaults to `Date.now`, injected by tests for the probe cache). 011 later adds `auth` to this options object.
  - `server/vercel.ts` passes `createDbFromEnv(process.env)?.db ?? null`.
  - `server/dev.ts` passes `null`: dev machines have no DB credentials (Development env vars were removed on purpose).
- [ ] AC3 Health. `GET /api/health` returns 200 `{ status: "ok", domain, commit, db }`, with exactly these keys and `cache-control: no-store`. `db` is one of:
  - `"unconfigured"`: `db` is null.
  - `"ok"`: `max(created_at)` in `drizzle.__drizzle_migrations` is ≥ the `when` of the last entry in the bundled `migrations/meta/_journal.json`.
  - `"behind"`: that value is lower, or the table is missing (SQLSTATE `42P01`).
  - `"down"`: any other error, or no answer within 3 s.

  `status` stays `"ok"` (liveness), and the body never holds an error message, host or SQLSTATE. A failure logs one fixed code (`db_probe_down`).

  The endpoint is public, so the probe is single-flight and cached per instance (ADR-024): concurrent requests share one in-flight probe, and its result is reused for 30 s (`DB_PROBE_TTL_MS`), or 5 s when it is `"down"` (`DB_PROBE_DOWN_TTL_MS`). Right after a deploy or migration, `db` can therefore read a stale `"behind"` for up to 30 s, or a stale `"down"` for up to 5 s.
- [ ] AC4 Guard table. An expand-only migration (`pnpm db:generate --name deploy_target`, CREATE TABLE only, lint-clean) adds `deploy_target`:
  - `host_sha256 text PRIMARY KEY CHECK (host_sha256 ~ '^[0-9a-f]{64}$')`;
  - `vercel_env text NOT NULL CHECK (vercel_env IN ('production','preview'))`;
  - `created_at timestamptz NOT NULL DEFAULT now()`.

  The primary key means one host can belong to only one environment. `TABLE_SCOPE.deploy_target = 'system'`, and it is listed in `SYSTEM_TABLES` with the reason "deploy guard, no person or household data".
- [ ] AC5 Migrate decision (pure). `decideMigrate(env)` in `server/db/migrate-guard.ts` returns one of `{ kind: 'skip' }`, `{ kind: 'fail', code }` or `{ kind: 'run', target, url, hostSha256 }`:
  - **Skip.** `VERCEL !== '1'` (local runs, CI, tests), or `VERCEL_ENV === 'development'`.
  - **`envUnknown`.** `VERCEL === '1'` and `VERCEL_ENV` is missing or not one of `production`, `preview`, `development`. This fails closed and never silently skips.
  - **`refMismatch`.** `production` without `VERCEL_GIT_COMMIT_REF === 'main'`, or `preview` without `'develop'`.
  - **`urlMissing`.** `DATABASE_URL_UNPOOLED` is absent or not a postgres URL.
  - **`pooledUrl`.** The host contains `-pooler`: migrations need a direct connection.
  - **Run.** `hostSha256 = sha256(lowercased hostname)` in hex. The URL gets the same `sslmode=verify-full` rewrite as AC1.
- [ ] AC6 Guarded migrate (orchestration). `guardedMigrate(conn, { target, hostSha256 })` runs these steps over an injected single-session `conn` (`query`, `migrate`):
  1. `pg_advisory_lock(hashtext('prato:db-migrate'))`.
  2. If `to_regclass('public.deploy_target')` exists and the host's row has another `vercel_env`, it returns `{ code: 'hostClaimedByOther' }` **without calling `migrate`**.
  3. It records the number of applied migrations, then calls `migrate()`.
  4. `INSERT … ON CONFLICT (host_sha256) DO NOTHING`, then it re-reads the row. If the row's env differs from `target`, it returns `hostClaimedByOther` (this only happens in a race).
  5. It returns `{ code: 'ok', applied: n }`. The lock is released in `finally`.

  Errors are returned as codes, and nothing prints SQL, the URL, the host or the hash.
- [ ] AC7 CLI and build step. `scripts/db-migrate.ts` exports `main(env, deps)`:
  - It calls `decideMigrate` first. On `skip` it prints `db:migrate skip` and exits 0 **before importing `pg`**.
  - On `fail` it prints `db:migrate fail <code>` and exits 1.
  - On `run` it dynamically imports `pg`, connects one `Client` (`connectionTimeoutMillis: 30000`, which allows for a Neon cold start) and runs `guardedMigrate` with `drizzle-orm/node-postgres/migrator`. It prints `db:migrate ok <target> applied=<n>` or `fail <code>`, and always calls `client.end()`.

  App `package.json`:
  - `"db:migrate": "node scripts/db-migrate.ts"`;
  - `build` ends with `&& node scripts/db-migrate.ts`, after the smoke check, so it is the last Vercel build step.

  The root `package.json` adds a `db:migrate` passthrough.
- [ ] AC8 Smoke stays offline. Before importing the bundled function, `scripts/smoke-output.ts` deletes `DATABASE_URL` from `process.env`. It then asserts `body.db === "unconfigured"`, so the Vercel build smoke never contacts Neon.
- [ ] AC9 Region. `funcConfig()` adds `regions: ["fra1"]`, next to Neon `aws-eu-central-1`. The exact-shape test in `scripts/vercel-output.test.ts` is updated.
- [ ] AC10 No credentials path (extends 010 AC8).
  - The `config.test.ts` "no test imports a DB driver" check also bans `from 'pg'`, `drizzle-orm/node-postgres` and `@vercel/functions` in test files. It keeps banning `@neondatabase` and `drizzle-orm/neon`.
  - `drizzle.config.ts` is unchanged.
  - No test opens a network socket: every DB test uses pglite or fakes.
- [ ] Privacy:
  - `deploy_target` stores only an environment name and a host hash. There is no host in plaintext and no person or household data.
  - The scope registry test stays green with the new `system` table.
  - Health and logs expose no identifiers.
  - Preview branches are copy-on-write from production (ADR-018 item 3), revisit before 024.
- [ ] pt-PT copy / a11y: N/A. There is no UI or user-facing string, and health values are API identifiers.
- [ ] Token budget (if MCP): N/A.

## Design
- **Domain (pure)**: none. The guard logic is deploy plumbing, not product logic. It is pure and lives in `server/db/migrate-guard.ts`, which has no driver import and uses `node:crypto` for the hash.
- **API / MCP**: `/api/health` gains `db` (AC3). There is no MCP change.
- **DB**:
  - `schema.ts` adds `deployTarget` and the generated migration `0001_deploy_target` (append-only, expand-only).
  - `scope.ts` registers the table.
  - `server/db/health.ts` has `probeDb(db, { expectedWhen, timeoutMs })`. It imports the journal JSON so esbuild bundles it.
- **Runtime driver (ADR-024)**: `pg` with `drizzle-orm/node-postgres` and `@vercel/functions` `attachDatabasePool`, over the pooled `DATABASE_URL`.
  - Neon recommends `pg` with `@vercel/functions` on Vercel Fluid compute, and `@neondatabase/serverless` for platforms such as Netlify and Workers, not Vercel. Its WebSocket `Pool` must be created and closed within one request handler (https://neon.com/docs/connect/choose-connection, https://neon.com/docs/guides/vercel-connection-methods).
  - `attachDatabasePool` releases idle clients before the function suspends (https://vercel.com/docs/functions/functions-api-reference/vercel-functions-package).
  - Migrations use the direct, unpooled URL, as Neon requires for Drizzle Kit and other migration tools (choose-connection).
  - `regions` in `.vc-config.json` is a Build Output API v3 field (https://vercel.com/docs/build-output-api/primitives).
- **Files** (about 550 lines, excluding the generated SQL/snapshot and the lockfile):
  - `apps/app/server/db/{env,client,health,migrate-guard,schema,scope}.ts` and `migrations/**` (generated).
  - `apps/app/server/{app,vercel,dev}.ts`.
  - `apps/app/scripts/{db-migrate,smoke-output,vercel-output}.ts` and `apps/app/package.json`.
  - Tests: `server/db/{env,health,migrate-guard,config}.test.ts`, `server/app.test.ts`, `scripts/{db-migrate,vercel-output}.test.ts`.
  - Root: `package.json`.
  - Docs: `docs/decisions.md` (ADR-024, already written), `docs/domain-model.md` (system table), `docs/backlog.md`, `docs/progress.md`, `README.md` (`db:migrate` skips locally).
- **New dependencies**: `pg`, `@vercel/functions` and dev `@types/pg` (ADR-024). `@neondatabase/serverless` is **not** added. 012 AC7's import ban applies to `pg` instead.
- **UI**: none.

## Test plan
- **Property tests** (fast-check, seeded, ≥ 200 runs):
  - D1: any env without `VERCEL === '1'` gives `skip`.
  - D2: `run` only happens when all AC5 conditions hold; production pairs only with `main`, preview only with `develop`.
  - D3: for random URLs with random user, password and host case, `hostSha256` is 64 hex characters, ignores case, and differs for different hosts. `JSON.stringify` of any non-`run` result never contains the password, the user or the host.
  - G1: on a fake `conn` with an in-memory claims map, take any sequence of `(target, host)` runs. A host is never accepted by both envs, and once a host is claimed by env E, a run by the other env on it never calls `migrate` and returns `hostClaimedByOther`.
- **Contract (pglite) tests**:
  - `migrate-guard.test.ts` starts from a fresh **unmigrated** PGlite with a `conn` adapter that uses the pglite migrator. It covers:
    - first preview run → `ok applied=2`, and the row is (hashA, preview);
    - re-run → `applied=0`;
    - production on hashA → refused, migrate not called, the schema is unchanged;
    - a DB pre-seeded with (hashP, production), as in a copy-on-write preview branch, accepts a preview on hashA;
    - the lock is taken and released, including when `migrate` throws;
    - `deploy_target` CHECK constraints (bad env, a non-hex hash) by SQLSTATE `23514`.
  - `health.test.ts` covers:
    - migrated pglite → `ok`;
    - a higher `expectedWhen` → `behind`;
    - the migrations table dropped in a throwaway DB → `behind`;
    - a closed client → `down`;
    - a never-resolving fake → `down` after the timeout (fake timers).
  - `app.test.ts` covers:
    - health with `db: null` → `unconfigured`, with the exact key set;
    - health with a pglite db → `ok`;
    - when down, the body has no error text.
  - `env.test.ts` covers `parseDbUrl`: missing, bad scheme, and the `sslmode` rewrite for `require`, `disable` and absent.
  - `db-migrate.test.ts` covers `main({})`, which skips with a `connect` dep that throws if called, and a `fail` exit code of 1. `migrations.test.ts`'s upgrade-path check covers `0001`.
  - The 010 CI job (`db migrations`) lints the new migration.
- **E2E**: none in CI (no Neon in tests). The owner verifies manually after the merge to `develop`:
  - the build log shows `db:migrate ok preview applied=2`;
  - `/api/health` on the develop preview (behind Deployment Protection) shows `db: "ok"`.

  After the owner's `develop → main` PR, the production log shows `ok production` and health shows `db: "ok"`.

## Out of scope
- Auth tables and `auth` in health (011), `scopedDb` (012), and repositories.
- Any migration run from GitHub Actions or a dev machine, `db:push` and `db:studio` (forbidden by ADR-023).
- Seeding data. Changing the expand-only lint. Neon Auth (off).

## Risks / notes
- **Owner steps**: none required. The integration, Frankfurt region, Preview/Production-only env vars, preview branching and `develop`/`main`-only deploys are already in place. Keep "Automatically expose System Environment Variables" on (the default): without `VERCEL_ENV` the build fails closed with `envUnknown`. Never "Promote to Production" a preview.
- **Fallback to production vars**: if the Neon branch limit is hit, a preview can receive production's URL. The guard then refuses (`hostClaimedByOther`) and the preview build fails. That is the intended signal: delete stale `preview/*` branches in Neon.
- **First-run ordering**: if a preview ever ran on production's host before production recorded it, production would later refuse. That is safe (fail closed); the owner resolves it manually. With branching on for Preview this cannot happen in normal operation.
- **Migrations are not rolled back with the code**: the migrator commits before the deployment goes live, and expand-only migrations keep Instant Rollback safe (ADR-023).
- **Fluid compute**: `attachDatabasePool` is harmless if Fluid is off. Pool `max: 5` is far below the Neon pooler limits.
