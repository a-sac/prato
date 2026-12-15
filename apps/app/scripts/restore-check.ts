/**
 * Restore drill check (spec 066f, RUNBOOK "Backups and restore"). Run by the owner against a
 * database restored from a dump (a new Neon branch or a local Postgres), never by agents or CI:
 * asserts that the applied-migration journal matches the committed one and that every
 * `TABLE_SCOPE` table exists. Read-only. Prints codes and table names only, never the URL, host
 * or any row.
 *
 * CLI: `pnpm --filter @prato/app restore-check` with `RESTORE_URL` set (preferred: no secret in
 * argv), or `--url <postgres url>` / `--url=<url>`.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { TABLE_SCOPE } from '../server/db/scope.ts';

export interface JournalEntry {
  /** Journal `when` (`created_at` in `drizzle.__drizzle_migrations`). */
  when: number;
  /** sha256 hex of the migration SQL file, as Drizzle stores it. */
  hash: string;
}
export interface ExpectedEntry extends JournalEntry {
  /** Migration file name (journal `tag`). */
  tag: string;
}

export type RestoreIssue =
  | { code: 'journalMissing' }
  | {
      code: 'journalMismatch';
      applied: number;
      expected: number;
      /** 0-based position of the first differing entry. */
      index: number;
      /** Name of the first differing entry (the expected one, or the applied position when extra). */
      entry: string;
      kind: 'differs' | 'missing' | 'extra';
    }
  | { code: 'tableMissing'; table: string };

function firstJournalDiff(
  applied: readonly JournalEntry[],
  expected: readonly ExpectedEntry[],
): Extract<RestoreIssue, { code: 'journalMismatch' }> | null {
  const sorted = [...applied].sort((x, y) => x.when - y.when);
  const n = Math.max(sorted.length, expected.length);
  for (let i = 0; i < n; i++) {
    const a = sorted[i];
    const e = expected[i];
    // i < max(len), so at least one side exists: a missing side never equals a present one.
    if (a?.when === e?.when && a?.hash === e?.hash) continue;
    return {
      code: 'journalMismatch',
      applied: sorted.length,
      expected: expected.length,
      index: i,
      entry: e ? e.tag : `#${String(i)}`,
      kind: !a ? 'missing' : !e ? 'extra' : 'differs',
    };
  }
  return null;
}

/**
 * Pure. `applied` are the rows of `drizzle.__drizzle_migrations` (null when the table is
 * absent), `expected` every committed journal entry in order, `present` the base tables found
 * in `public`.
 */
export function checkRestore(input: {
  applied: readonly JournalEntry[] | null;
  expected: readonly ExpectedEntry[];
  present: readonly string[];
  required: readonly string[];
}): RestoreIssue[] {
  const issues: RestoreIssue[] = [];
  if (input.applied === null) issues.push({ code: 'journalMissing' });
  else {
    const diff = firstJournalDiff(input.applied, input.expected);
    if (diff) issues.push(diff);
  }
  const have = new Set(input.present);
  for (const table of [...input.required].sort()) {
    if (!have.has(table)) issues.push({ code: 'tableMissing', table });
  }
  return issues;
}

export interface RestoreDeps {
  query: <T>(text: string) => Promise<T[]>;
  expected: readonly ExpectedEntry[];
}

export async function runRestoreCheck(deps: RestoreDeps): Promise<RestoreIssue[]> {
  const [reg] = await deps.query<{ present: boolean }>(
    `select to_regclass('drizzle.__drizzle_migrations') is not null as present`,
  );
  const applied = reg?.present
    ? (
        await deps.query<{ created_at: string; hash: string }>(
          'select created_at::text as created_at, hash from drizzle.__drizzle_migrations',
        )
      ).map((r) => ({ when: Number(r.created_at), hash: r.hash }))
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
        ? `journalMismatch\t${i.kind} at #${String(i.index)} ${i.entry} (applied=${String(i.applied)} expected=${String(i.expected)})`
        : i.code,
  );
}

export function committedJournal(): ExpectedEntry[] {
  const dir = fileURLToPath(new URL('../server/db/migrations/', import.meta.url));
  const j = JSON.parse(readFileSync(`${dir}meta/_journal.json`, 'utf8')) as {
    entries: { when: number; tag: string }[];
  };
  return j.entries.map((e) => ({
    when: e.when,
    tag: e.tag,
    hash: createHash('sha256')
      .update(readFileSync(`${dir}${e.tag}.sql`, 'utf8'))
      .digest('hex'),
  }));
}

async function main(argv: string[]): Promise<number> {
  const url = parseUrlArg(argv) ?? nonEmpty(process.env.RESTORE_URL);
  if (!url) {
    console.error('restore-check: set RESTORE_URL (or pass --url <postgres url>)');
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
