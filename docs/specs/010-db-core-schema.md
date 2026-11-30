---
id: 010
slug: db-core-schema
milestone: M1
critical: true         # first DB migrations, expand-only policy, privacy scoping registry for person data
deps: [002]
blocked_on: ""
---

# 010 — DB: Drizzle + pglite tests + migration safety CI; core schema (household, person, profile)

The full item (schema, pglite harness, migration checks, Neon runtime client, guarded migrate-on-deploy, health probe) is about 950 changed lines, so it is split. **010** (this spec) covers everything that runs without Neon: the schema, the first migration, the pglite harness, the privacy scope registry, the migration safety checks and their CI job, and the Vercel preview filter that keeps Neon within its branch limit. **010a** covers the Neon wiring: the runtime client, `db` in `/api/health`, the guarded `db:migrate` in the Vercel build, and the `fra1` region. 011 now depends on 010a. The split is recorded in `docs/backlog.md`. The Neon apply strategy is decided here (see Design) so the owner can provision correctly now.

## Goal
Every later item stores person or household data, so the first schema has to make privacy (rule 4, safety 10) and safe evolution structural rather than a convention. This item delivers the minimal core tables, a registry that classifies every table as person-, household- or system-scoped (012's `scopedDb` reads it), a fast in-memory Postgres (pglite) for tests, and a CI gate that rejects migrations that would drop, rewrite or break existing data. It never touches Neon and holds no credentials.

## Acceptance criteria
- [x] AC1 Schema. Given `apps/app/server/db/schema.ts`, Then it defines exactly these tables, with `uuid` primary keys defaulting to `gen_random_uuid()` and `timestamptz` `created_at`/`updated_at` columns defaulting to `now()`:
  - `household (id, name text null CHECK char_length(name) <= 80, created_at, updated_at)`.
  - `person (id, household_id uuid not null FK → household.id ON DELETE RESTRICT, role text not null CHECK role IN ('owner','partner'), display_name text not null CHECK char_length(btrim(display_name)) BETWEEN 1 AND 60, created_at, updated_at)` with `UNIQUE (household_id, role)`. This gives at most one owner and one partner, so at most 2 people per household.
  - `nutrition_profile (id, person_id uuid not null UNIQUE FK → person.id ON DELETE CASCADE, created_at, updated_at)`. This is the 0..1 profile anchor; 022 and 025b add columns.
- [x] AC2 First migration. Given `pnpm db:generate`, Then `server/db/migrations/` holds one generated migration (`--name core_schema`) that creates the AC1 tables. Re-running generate produces no new file (no drift).
- [x] AC3 pglite harness. Given `createTestDb()` from `server/db/test/pglite.ts`, When it is called, Then it returns `{ db, close }` on a fresh in-memory PGlite with all migrations applied through `drizzle-orm/pglite/migrator`. Applying the migrations a second time is a no-op and does not throw.
- [x] AC4 Constraints (pglite). Each of these is rejected with a Postgres constraint error (asserted by SQLSTATE, not message):
  - role `'admin'`;
  - a second owner, or a third person, in one household;
  - a blank or 61-character `display_name`;
  - an 81-character household name;
  - a second profile for the same person;
  - a profile for a non-existent person;
  - deleting a household that still has people (`ON DELETE RESTRICT` raises `23001` restrict_violation, not `23503`).
- [x] AC5 Expand-only lint. Given a migration SQL file, When `lintMigrationSql(sql)` (pure, in `scripts/check-migrations.ts`) runs with SQL comments stripped and matching case-insensitive, Then it reports one issue per offending statement, with codes:
  - `drop` (any `DROP`);
  - `rename`;
  - `alterType` (`ALTER COLUMN … TYPE`);
  - `setNotNull`;
  - `dataRewrite` (`UPDATE`, `DELETE`, `TRUNCATE`);
  - `notNullNoDefault` (`ADD COLUMN … NOT NULL` without `DEFAULT`);
  - `constraintOnExisting` (`ADD CONSTRAINT` or `CREATE UNIQUE INDEX` on a table not created in the same file);
  - `unsupported` (any statement outside the expand-only forms: `CREATE TABLE`, `CREATE [UNIQUE] INDEX`, `ALTER TABLE … ADD …`, `CREATE TYPE`, `ALTER TYPE … ADD VALUE`, bare `CREATE SCHEMA`, `COMMENT ON`). This rejects `DO`, functions, procedures, triggers, `CALL`, `EXECUTE`, `SELECT` and DML, whose dollar-quoted or literal bodies the rules cannot see.

  The AC2 migration has zero issues. There is no allowlist: a future contract migration needs its own `critical` spec that changes this check.
- [x] AC6 Append-only. Given the list of changed files against a base ref, When `checkAppendOnly(changes, baseMigrations, headMigrations)` runs, Then it reports:
  - `modified` or `deleted` for any existing migration SQL or snapshot;
  - `journalRewritten` if drizzle-kit's journal (when present) is not a strict prefix-extension of the base journal;
  - `outOfOrder` if a new migration's timestamp/index is not greater than every base migration's.
- [x] AC7 CI job. Given `.github/workflows/ci.yml`, Then a new job `db migrations` runs on PRs and pushes. It checks out with `fetch-depth: 0` and runs these steps in order; any failure fails the job:
  - `pnpm --filter @prato/app db:check`: `drizzle-kit check`, then `node scripts/check-migrations.ts --base <ref>`. The base ref is `pull_request.base.sha`; on a push it is `github.event.before`, falling back to `origin/develop` when that is all zeros.
  - `pnpm --filter @prato/app db:generate` followed by `git diff --exit-code && test -z "$(git status --porcelain)"`.
  - `pnpm --filter @prato/app test server/db`.

  The job has no secrets and no `env` database URL.
- [x] AC8 No credentials path. `drizzle.config.ts` reads no `process.env` and has no `dbCredentials`. There is no `db:push` or `db:studio` script. No test imports a Neon driver. A test asserts the config object has no `dbCredentials` key.
- [x] AC9 Preview budget. Given `vercel.json`, Then `git.deploymentEnabled` is exactly `{ "**": false, "develop": true, "main": true }`. Only `develop` (preview) and `main` (production) deploy, so feat/* and dependabot/* branches never create Neon `preview/*` branches (free plan: 10 per project). A test in `scripts/vercel-output.test.ts` asserts it.
- [x] Privacy:
  - `server/db/scope.ts` exports `TABLE_SCOPE: Record<TableName, 'root' | 'household' | 'person' | 'system'>` (`household` is root, `person` is household, `nutrition_profile` is person). A test asserts all of the following:
    - every table exported from `schema.ts` is classified, and nothing else is;
    - each `person`-scoped table has `person_id uuid NOT NULL` with an FK to `person.id` `ON DELETE CASCADE`;
    - each `household`-scoped table has `household_id uuid NOT NULL` with an FK to `household.id`;
    - the only `root` table is `household`;
    - each `system` table has neither column and appears in a commented allowlist (empty in 010).
  - Deleting person A deletes A's profile and leaves B's (same household) untouched, which supports safety 13.
  - All fixtures are synthetic.
- [x] pt-PT copy / a11y: N/A. There is no UI and no user-facing string. Constraint names and issue codes are English identifiers.
- [x] Token budget (if MCP): N/A.

## Design
- **Domain (pure)**: none. DB constraints mirror domain invariants (≤ 2 people, 0..1 profile); the planner logic stays in `packages/domain`.
- **API / MCP**: none in 010. 010a adds `createApp({ commit, db })` and `db` in `/api/health`.
- **DB** (`apps/app/server/db/`):
  - `schema.ts`: the AC1 tables, with named constraints (`person_role_check`, `person_household_role_key`, …) and `updated_at` via `$onUpdate`.
  - `types.ts`: `export type Db = PgDatabase<PgQueryResultHKT, typeof schema>`, which is shared by the pglite and Neon drivers so repository code is driver-agnostic.
  - `scope.ts`: `TABLE_SCOPE`.
  - `migrations/`: drizzle-kit output, committed as generated.
  - `test/pglite.ts`: `createTestDb`.
  - `test/fixtures.ts`: `seedHouseholds(db)`, which creates synthetic household H1 (owner "Pessoa A", partner "Pessoa B", each with a profile) and H2 (owner "Pessoa C"), and returns their ids for 012's cross-person tests.
  - `apps/app/drizzle.config.ts`: `dialect: 'postgresql'`, `schema`, `out` (AC8).
- **Scripts**: `apps/app/scripts/check-migrations.ts`.
  - Pure exports: `lintMigrationSql` and `checkAppendOnly`.
  - CLI: it reads `git diff --name-status <base>...HEAD -- server/db/migrations` and the base journal through `git show`, and prints only codes and file names.
  - Node 24 type stripping, erasable syntax only, as in 002.
- **Scripts in `package.json`**:
  - App: `db:generate` (`drizzle-kit generate`) and `db:check`.
  - Root: `db:generate` and `db:check` pass through with `--filter @prato/app`. `db:migrate` arrives in 010a.
- **Vitest**: `server/db/**/*.test.ts` runs in 002's node project. `tsconfig.server.json` includes `drizzle.config.ts`.
- **Neon apply strategy (decided here, implemented in 010a; no GitHub secret, agents never hold DB credentials)**:
  - Migrations reach Neon only from the Vercel build, in a final `db:migrate` step that uses the integration's `DATABASE_URL_UNPOOLED`:
    - `VERCEL_ENV=production` means a `main` deploy, which only happens on the owner's reviewed merge; it migrates the production branch.
    - `VERCEL_ENV=preview` means `develop`; it migrates its own `preview/develop` Neon branch.
    - Anything else (local runs, CI) skips without network.
  - Guard: a `system` table `deploy_target (vercel_env, host_sha256)`. A preview build refuses (and fails) if its host hash was recorded by production. A production build refuses if its host hash was recorded by a preview. Previews that fall back to production variables (branching off, or the branch limit hit) therefore cannot migrate production or deploy on top of it.
  - The Drizzle migrator applies pending migrations in one transaction before the new deployment goes live. Expand-only migrations keep the old code and Instant Rollback working.
- **UI**: none.
- **ADR** (next free number, landing in this PR):
  - Drizzle ORM and drizzle-kit, with migrations committed and generated only.
  - pglite for tests.
  - The `@neondatabase/serverless` Pool with `drizzle-orm/neon-serverless` (interactive transactions, Node 24 global WebSocket, portable) for 010a.
  - The expand-only policy and its CI gate.
  - The Neon apply strategy and guard above.
  - `git.deploymentEnabled` limited to `develop` and `main`.
  - The `TABLE_SCOPE` registry.
  - New dependencies: `drizzle-orm`, `@neondatabase/serverless` (added in 010a), `drizzle-kit` (dev), `@electric-sql/pglite` (dev).
- **Files** (about 600 lines; generated migration SQL and snapshot JSON and the lockfile excluded):
  - `apps/app/{package.json, drizzle.config.ts, vitest.config.ts, tsconfig.server.json}`.
  - `apps/app/server/db/{schema,types,scope}.ts`, `server/db/migrations/**` (generated), `server/db/test/{pglite,fixtures}.ts`.
  - `server/db/{schema,scope,migrations}.test.ts`.
  - `apps/app/scripts/{check-migrations,check-migrations.test}.ts`, `scripts/vercel-output.test.ts` (AC9).
  - Root: `package.json`, `vercel.json`, `.github/workflows/ci.yml`.
  - Docs: `docs/decisions.md`, `docs/domain-model.md` (table names and scope registry), `docs/backlog.md`, `docs/progress.md`, `README.md` (db commands).

## Test plan
- **Property tests** (fast-check, seeded, ≥ 200 runs):
  - L1: random create-only DDL lints clean. That means `CREATE TABLE` with random identifiers and columns, `CREATE INDEX`, `ADD COLUMN` that is nullable or has a default, and FKs added on tables created in the same file.
  - L2: injecting one forbidden statement (from a catalog with one template per AC5 code, in random case and at a random position) yields exactly that code once.
  - L3: forbidden statements inside `--` or `/* */` comments yield nothing.
  - A1: with random base/head migration lists, any `M`/`D` status on an existing file gives `modified`/`deleted`; head = base + k new, later files passes; a new file with an earlier timestamp gives `outOfOrder`.
- **Contract (pglite) tests**:
  - `schema.test.ts` covers AC4 (one test per constraint, SQLSTATE `23514`/`23505`/`23503`), the uuid and timestamp defaults, the privacy cascade (A deleted, B's profile intact), and that `updated_at` changes on update.
  - `migrations.test.ts` covers AC3 (fresh apply plus a no-op re-run). It also covers upgrade-path monotonicity, which future migrations inherit:
    - Execute the migration files in drizzle-kit order, step by step, seeding `seedHouseholds` once the core tables exist.
    - After each step, every pre-existing `(table, column)` in `information_schema` still exists and the row counts are unchanged.
    - The final `public` tables equal `Object.keys(TABLE_SCOPE)`.
  - `scope.test.ts` covers the privacy registry invariants through `getTableConfig`.
  - `vercel-output.test.ts` covers AC9. A config test covers AC8.
- **CI**: the `db migrations` job (AC7) on this PR, plus a throwaway local commit in the PR description showing that a `DROP COLUMN` migration fails the job (run locally, not committed).
- **E2E**: none (no UI).

## Out of scope
- 010a: the Neon client (`server/db/client.ts`), `createApp({ db })`, `/api/health` `db: ok|behind|down|unconfigured` (no error text), `db:migrate` with the `deploy_target` guard, `regions: ["fra1"]` in `.vc-config.json`, and the owner's verification on the develop preview.
- 011: auth tables, plus `person.user_id` (nullable and unique, as an expand-only change).
- 012: `scopedDb(personId)`, households, invites and visibility prefs.
- Repositories and any API that reads person rows. Allergies and dislikes (028), goals and athlete data (025b).

## Risks / notes
- **Owner setup (now)**:
  - Connect Neon to the Vercel project for Production and Preview only.
  - Tick "Create database branch for deployment: Preview" and leave Production unticked.
  - Keep Deployment Protection on for previews.
  - Set pre-production deployment retention to the shortest option.
  - Never use "Promote to Production" on a preview: that skips the production migrate step.
  - No GitHub secret is needed.
- **Neon branches before this merges**: until AC9 lands, every feat/* and Dependabot preview creates a `preview/*` Neon branch. If the Neon console shows about 8, the owner deletes the merged ones (they are empty, since no migrations run before 010a).
- **Preview branches copy production data** (copy-on-write from the default branch). `preview/develop` is created now, while production is empty, and is then reused. If it is ever recreated after real data lands (024), it would hold a copy of health data behind Deployment Protection. Revisit before 024.
- **Drizzle 0.x vs 1.x layout** (journal vs per-folder): `checkAppendOnly` keys on drizzle-kit's own ordering. The implementer pins the latest stable version and adapts the parser, not the policy.
- **003 impact**: there are no per-PR Vercel previews after this lands. 003's browser smoke targets the `develop` preview after merge, or a local server in CI (noted in the backlog).
