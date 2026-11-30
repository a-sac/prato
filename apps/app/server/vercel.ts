import { getRequestListener } from '@hono/node-server';
import { createApp } from './app.js';
import { createDbFromEnv } from './db/client.ts';

const commit = process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) ?? 'dev';

export default getRequestListener(
  createApp({ commit, db: createDbFromEnv(process.env)?.db ?? null }).fetch,
);
