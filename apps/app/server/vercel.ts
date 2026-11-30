import { getRequestListener } from '@hono/node-server';
import { createApp } from './app.js';
import { createDbFromEnv } from './db/client.ts';

const commit = process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) ?? 'dev';

const client = createDbFromEnv(process.env);

export default getRequestListener(
  createApp({ commit, db: client?.db ?? null, ...(client ? { pool: client.pool } : {}) }).fetch,
);
