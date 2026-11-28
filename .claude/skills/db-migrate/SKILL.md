---
name: db-migrate
description: Safely create and apply a Drizzle migration (generate, review SQL, test on pglite, apply to a Neon preview branch). Migrations that drop or alter data are critical.
argument-hint: <change description>
---
1. Edit the schema in `apps/app/server/db/schema.ts` for: $ARGUMENTS.
2. `pnpm db:generate`, then read the generated SQL. If it drops or renames columns or tables, or rewrites data, stop: the change is `critical` (expand → migrate → contract pattern; get owner approval via `/blocker`).
3. Run the migration tests (`pnpm --filter @prato/app test db`) against pglite.
4. Commit schema + migration together. CI applies migrations to Neon on merge; never run them against production by hand.
