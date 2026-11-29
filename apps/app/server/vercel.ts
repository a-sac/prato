import { getRequestListener } from '@hono/node-server';
import { createApp } from './app.js';

const commit = process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) ?? 'dev';

export default getRequestListener(createApp({ commit }).fetch);
