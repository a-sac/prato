/**
 * Restore drill check (spec 066f, RUNBOOK "Backups and restore"). Run by the owner against a
 * database restored from a dump (a new Neon branch or a local Postgres), never by agents or CI:
 * asserts that the applied-migration journal matches the committed one and that every
 * `TABLE_SCOPE` table exists. Read-only. Prints codes and table names only, never the URL, host
 * or any row.
 *
 * CLI: `pnpm --filter @prato/app restore-check --url <postgres url>` (or `--url=<url>`).
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { TABLE_SCOPE } from '../server/db/scope.ts';

export type RestoreIssue =
  | { code: 'journalMissing' }
  | { code: 'journalMismatch'; applied: number; expected: number }
  | { code: 'tableMissing'; table: string };

/**
 * Pure. `applied` are the `created_at` values of `drizzle.__drizzle_migrations` (null when the
 * table is absent), `expected` the `when` of every committed journal entry, `present` the base
 * tables found in `public`.
 */
export function checkRestore(input: {
  applied: readonly number[] | null;
  expected: readonly number[];
  present: readonly string[];
  required: readonly string[];
}): RestoreIssue[] {
  const issues: RestoreIssue[] = [];
  const { applied, expected } = input;
  if (applied === null) issues.push({ code: 'journalMissing' });
  else {
    const a = [...applied].sort((x, y) => x - y);
    const e = [...expected].sort((x, y) => x - y);
    if (a.length !== e.length || a.some((v, i) => v !== e[i])) {
      issues.push({ code: 'journalMismatch', applied: a.length, expected: e.length });
    }
  }
  const have = new Set(input.present);
  for (const table of [...input.required].sort()) {
    if (!have.has(table)) issues.push({ code: 'tableMissing', table });
  }
  return issues;
}

export interface RestoreDeps {
  query: <T>(text: string) => Promise<T[]>;
  expected: readonly number[];
}

export async function runRestoreCheck(deps: RestoreDeps): Promise<RestoreIssue[]> {
  const [reg] = await deps.query<{ present: boolean }>(
    `select to_regclass('drizzle.__drizzle_migrations') is not null as present`,
  );
  const applied = reg?.present
    ? (
        await deps.query<{ created_at: string }>(
          'select created_at::text as created_at from drizzle.__drizzle_migrations',
        )
      ).map((r) => Number(r.created_at))
    : null;
  const present = (
    await deps.query<{ table_name: string }>(
      `select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`,
    )
  ).map((r) => r.table_name);
  return checkRestore({
    applied,
    expected: deps.expected,
    present,
    required: Object.keys(TABLE_SCOPE),
  });
}

const nonEmpty = (v: string | undefined) => (v?.trim() ? v.trim() : null);

/** `--url <v>` or `--url=<v>`; null when absent or empty. */
export function parseUrlArg(argv: readonly string[]): string | null {
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] ?? '';
    if (a === '--url') return nonEmpty(argv[i + 1]);
    if (a.startsWith('--url=')) return nonEmpty(a.slice(6));
  }
  return null;
}

export function format(issues: readonly RestoreIssue[]): string[] {
  return issues.map((i) =>
    i.code === 'tableMissing'
      ? `tableMissing\t${i.table}`
      : i.code === 'journalMismatch'
        ? `journalMismatch\tapplied=${String(i.applied)} expected=${String(i.expected)}`
        : i.code,
  );
}

function committedJournal(): number[] {
  const path = fileURLToPath(
    new URL('../server/db/migrations/meta/_journal.json', import.meta.url),
  );
  const j = JSON.parse(readFileSync(path, 'utf8')) as { entries: { when: number }[] };
  return j.entries.map((e) => e.when);
}

async function main(argv: string[]): Promise<number> {
  const url = parseUrlArg(argv);
  if (!url) {
    console.error('restore-check: pass --url <postgres url>');
    return 2;
  }
  const { default: pg } = await import('pg');
  const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 30_000 });
  client.on('error', () => undefined);
  try {
    await client.connect();
  } catch {
    console.error('restore-check: could not connect');
    return 2;
  }
  try {
    const issues = await runRestoreCheck({
      query: async <T>(text: string) => (await client.query(text)).rows as T[],
      expected: committedJournal(),
    });
    if (issues.length) {
      console.error('restore-check: FAILED');
      for (const l of format(issues)) console.error(l);
      return 1;
    }
    console.log(`restore-check: ok (${String(Object.keys(TABLE_SCOPE).length)} tables)`);
    return 0;
  } catch {
    console.error('restore-check: query failed');
    return 2;
  } finally {
    await client.end().catch(() => undefined);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
