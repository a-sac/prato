/**
 * Deploy guard for build-time migrations (spec 010a, ADR-023/024). Pure decision plus an
 * orchestration over an injected single-session connection; no driver import. Nothing here prints
 * or returns SQL, the URL, the host or its hash: results are codes only.
 */
import { createHash } from 'node:crypto';
import { parseDbUrl } from './env.ts';

export type Target = 'production' | 'preview';
export type DecideFailCode = 'envUnknown' | 'refMismatch' | 'urlMissing' | 'pooledUrl';

export type MigrateDecision =
  | { kind: 'skip' }
  | { kind: 'fail'; code: DecideFailCode }
  | { kind: 'run'; target: Target; url: string; hostSha256: string };

export type MigrateEnv = Readonly<Record<string, string | undefined>>;

const REF: Record<Target, string> = { production: 'main', preview: 'develop' };

export function decideMigrate(env: MigrateEnv): MigrateDecision {
  if (env.VERCEL !== '1') return { kind: 'skip' };
  const vercelEnv = env.VERCEL_ENV;
  if (vercelEnv === 'development') return { kind: 'skip' };
  if (vercelEnv !== 'production' && vercelEnv !== 'preview') {
    return { kind: 'fail', code: 'envUnknown' };
  }
  if (env.VERCEL_GIT_COMMIT_REF !== REF[vercelEnv]) return { kind: 'fail', code: 'refMismatch' };
  const parsed = parseDbUrl(env.DATABASE_URL_UNPOOLED);
  if (!parsed) return { kind: 'fail', code: 'urlMissing' };
  if (parsed.hostname.includes('-pooler')) return { kind: 'fail', code: 'pooledUrl' };
  return {
    kind: 'run',
    target: vercelEnv,
    url: parsed.url,
    hostSha256: createHash('sha256').update(parsed.hostname).digest('hex'),
  };
}

/** One database session: every call must run on the same connection (the advisory lock is per session). */
export interface MigrateConn {
  query: <T>(text: string, params?: unknown[]) => Promise<T[]>;
  migrate: () => Promise<void>;
}

export type GuardResult =
  | { code: 'ok'; applied: number }
  | { code: 'hostClaimedByOther' }
  | { code: 'migrateFailed' }
  | { code: 'dbError' };

export const GUARD_SQL = {
  lock: `select pg_advisory_lock(hashtext('prato:db-migrate'))`,
  unlock: `select pg_advisory_unlock(hashtext('prato:db-migrate'))`,
  guardTableExists: `select to_regclass('public.deploy_target') is not null as present`,
  migrationsTableExists: `select to_regclass('drizzle.__drizzle_migrations') is not null as present`,
  countApplied: `select count(*)::int as n from drizzle.__drizzle_migrations`,
  claimOf: `select vercel_env from deploy_target where host_sha256 = $1`,
  claim: `insert into deploy_target (host_sha256, vercel_env) values ($1, $2) on conflict (host_sha256) do nothing`,
} as const;

async function present(conn: MigrateConn, text: string): Promise<boolean> {
  const [row] = await conn.query<{ present: boolean }>(text);
  return row?.present === true;
}

async function claimOf(conn: MigrateConn, hostSha256: string): Promise<string | undefined> {
  const [row] = await conn.query<{ vercel_env: string }>(GUARD_SQL.claimOf, [hostSha256]);
  return row?.vercel_env;
}

async function countApplied(conn: MigrateConn): Promise<number> {
  if (!(await present(conn, GUARD_SQL.migrationsTableExists))) return 0;
  const [row] = await conn.query<{ n: number | string }>(GUARD_SQL.countApplied);
  return Number(row?.n ?? 0);
}

export async function guardedMigrate(
  conn: MigrateConn,
  { target, hostSha256 }: { target: Target; hostSha256: string },
): Promise<GuardResult> {
  let locked = false;
  try {
    await conn.query(GUARD_SQL.lock);
    locked = true;
    if (await present(conn, GUARD_SQL.guardTableExists)) {
      const owner = await claimOf(conn, hostSha256);
      if (owner !== undefined && owner !== target) return { code: 'hostClaimedByOther' };
    }
    const before = await countApplied(conn);
    try {
      await conn.migrate();
    } catch {
      return { code: 'migrateFailed' };
    }
    const after = await countApplied(conn);
    await conn.query(GUARD_SQL.claim, [hostSha256, target]);
    if ((await claimOf(conn, hostSha256)) !== target) return { code: 'hostClaimedByOther' };
    return { code: 'ok', applied: after - before };
  } catch {
    return { code: 'dbError' };
  } finally {
    if (locked) {
      try {
        await conn.query(GUARD_SQL.unlock);
      } catch {
        // The session ends right after; Postgres drops session locks on disconnect.
      }
    }
  }
}
