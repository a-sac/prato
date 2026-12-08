import { getRequestListener } from '@hono/node-server';
import { createApp } from './app.js';
import { resolveAuthConfig } from './auth/http.ts';
import { createDbFromEnv } from './db/client.ts';
import { createFoodData } from './foods/data.ts';
import { insaTable } from './foods/insa-bundled.ts';

const commit = process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) ?? 'dev';

const client = createDbFromEnv(process.env);
// Parsed once per instance; an invalid config logs its reason code once and serves 503 on auth.
const auth = resolveAuthConfig(process.env);

export default getRequestListener(
  createApp({
    commit,
    foods: createFoodData(insaTable),
    db: client?.db ?? null,
    auth,
    ...(client ? { pool: client.pool } : {}),
  }).fetch,
);
