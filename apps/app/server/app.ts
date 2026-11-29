import { nextFloat, seedRng } from '@prato/domain';
import { Hono } from 'hono';

export interface AppOptions {
  commit: string;
}

export function createApp({ commit }: AppOptions) {
  const app = new Hono().basePath('/api');

  app.get('/health', (c) => {
    const [value] = nextFloat(seedRng(1));
    c.header('cache-control', 'no-store');
    return c.json({
      status: 'ok',
      domain: value >= 0 && value < 1 ? 'ok' : 'fail',
      commit,
    });
  });

  app.notFound((c) => c.json({ error: 'not_found' }, 404));
  app.onError((err, c) => {
    console.error(err);
    return c.json({ error: 'internal' }, 500);
  });

  return app;
}
