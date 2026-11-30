import { nextFloat, seedRng } from '@prato/domain';
import { Hono } from 'hono';
import { LATEST_MIGRATION_WHEN, probeDb } from './db/health.ts';
import type { Db } from './db/types.ts';

export interface AppOptions {
  commit: string;
  /** `null` when no database is configured (local dev, CI, the build smoke). */
  db: Db | null;
}

const DB_PROBE_TIMEOUT_MS = 3000;

export function createApp({ commit, db }: AppOptions) {
  const app = new Hono().basePath('/api');

  app.get('/health', async (c) => {
    const [value] = nextFloat(seedRng(1));
    const dbStatus = db
      ? await probeDb(db, { expectedWhen: LATEST_MIGRATION_WHEN, timeoutMs: DB_PROBE_TIMEOUT_MS })
      : 'unconfigured';
    c.header('cache-control', 'no-store');
    return c.json({
      status: 'ok',
      domain: value >= 0 && value < 1 ? 'ok' : 'fail',
      commit,
      db: dbStatus,
    });
  });

  app.notFound((c) => c.json({ error: 'not_found' }, 404));
  app.onError((err, c) => {
    console.error(err);
    return c.json({ error: 'internal' }, 500);
  });

  return app;
}
