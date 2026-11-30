/**
 * Database reachability and schema currency for `/api/health` (spec 010a, AC3). Returns an API
 * identifier only; failures log one fixed code and never expose error text, host or SQLSTATE.
 */
import { sql } from 'drizzle-orm';
import journal from './migrations/meta/_journal.json' with { type: 'json' };
import type { Db } from './types.ts';

export type DbProbe = 'ok' | 'behind' | 'down';

/** `when` of the newest migration bundled with this build. */
export const LATEST_MIGRATION_WHEN: number = Math.max(...journal.entries.map((e) => e.when));

const UNDEFINED_TABLE = '42P01';

function sqlState(err: unknown): string | undefined {
  for (let e: unknown = err, i = 0; e && typeof e === 'object' && i < 3; i++) {
    const code = (e as { code?: unknown }).code;
    if (typeof code === 'string') return code;
    e = (e as { cause?: unknown }).cause;
  }
  return undefined;
}

async function latestApplied(db: Db): Promise<number | null> {
  const res: unknown = await db.execute(
    sql`select max(created_at)::text as m from drizzle.__drizzle_migrations`,
  );
  const rows = Array.isArray(res) ? res : (res as { rows?: unknown[] } | null)?.rows;
  const m = (rows?.[0] as { m?: unknown } | undefined)?.m;
  return typeof m === 'string' || typeof m === 'number' ? Number(m) : null;
}

export async function probeDb(
  db: Db,
  { expectedWhen, timeoutMs }: { expectedWhen: number; timeoutMs: number },
): Promise<DbProbe> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<'down'>((resolve) => {
    timer = setTimeout(() => {
      resolve('down');
    }, timeoutMs);
  });
  const probe = latestApplied(db).then(
    (when): DbProbe => (when !== null && when >= expectedWhen ? 'ok' : 'behind'),
    (err: unknown): DbProbe => (sqlState(err) === UNDEFINED_TABLE ? 'behind' : 'down'),
  );
  try {
    const result = await Promise.race([probe, timeout]);
    if (result === 'down') console.error('db_probe_down');
    return result;
  } finally {
    clearTimeout(timer);
  }
}
