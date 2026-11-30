/**
 * Runtime database client for the deployed API (spec 010a, ADR-024): `pg` Pool over the
 * integration's pooled `DATABASE_URL`, registered with Vercel Fluid compute. Returns `null` when
 * unconfigured; never throws and never reads `.env*`.
 */
import { attachDatabasePool } from '@vercel/functions';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { parseDbUrl } from './env.ts';
import * as schema from './schema.ts';
import type { Db } from './types.ts';

export interface DbClient {
  db: Db;
  pool: pg.Pool;
}

export function createDbFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): DbClient | null {
  const parsed = parseDbUrl(env.DATABASE_URL);
  if (!parsed) return null;
  const pool = new pg.Pool({
    connectionString: parsed.url,
    max: 5,
    connectionTimeoutMillis: 5000,
  });
  pool.on('error', () => {
    console.error('db_pool_error');
  });
  attachDatabasePool(pool);
  const db: Db = drizzle({ client: pool, schema });
  return { db, pool };
}
