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

/** The slice of `pg.Pool` the probe needs, so tests can stub it. */
export interface ProbePool {
  connect(): Promise<ProbeClient>;
}
export interface ProbeClient {
  query(text: string): Promise<{ rows: unknown[] }>;
  /** A truthy argument destroys the connection instead of returning it to the pool. */
  release(destroy?: boolean): void;
}

const LATEST_SQL = 'select max(created_at)::text as m from drizzle.__drizzle_migrations';

/**
 * Runs the probe on a checked-out client with a server-side `statement_timeout` shorter than the
 * budget, so a stuck query is cancelled by Postgres. If the budget still runs out (or the client
 * checks out late), the client is destroyed, never returned to the pool.
 */
async function latestAppliedOnPool(
  pool: ProbePool,
  timeoutMs: number,
  abandoned: () => boolean,
): Promise<number | null> {
  const client = await pool.connect();
  let destroy = true;
  try {
    if (abandoned()) return null;
    await client.query('begin');
    const stmtMs = Math.max(1, Math.trunc(timeoutMs) - 500);
    await client.query(`set local statement_timeout = ${String(stmtMs)}`);
    const res = await client.query(LATEST_SQL);
    await client.query('rollback');
    destroy = abandoned();
    const m = (res.rows[0] as { m?: unknown } | undefined)?.m;
    return typeof m === 'string' || typeof m === 'number' ? Number(m) : null;
  } finally {
    client.release(destroy);
  }
}

export async function probeDb(
  db: Db,
  { expectedWhen, timeoutMs }: { expectedWhen: number; timeoutMs: number },
  pool?: ProbePool,
): Promise<DbProbe> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  const timeout = new Promise<'down'>((resolve) => {
    timer = setTimeout(() => {
      timedOut = true;
      resolve('down');
    }, timeoutMs);
  });
  const applied = pool ? latestAppliedOnPool(pool, timeoutMs, () => timedOut) : latestApplied(db);
  const probe = applied.then(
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
