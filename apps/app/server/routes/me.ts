/**
 * `GET /api/me` (spec 011a AC8, 012 AC9), behind `requireSession`. Receives the bound `readMe` and never
 * imports `db`, so the route layer cannot run unscoped queries (012 AC7).
 */
import { Hono } from 'hono';
import type { Me } from '../db/me.ts';
import type { SessionEnv } from '../http/session.ts';

export interface MeDeps {
  readMe: (userId: string) => Promise<Me>;
}

export function meRoutes({ readMe }: MeDeps) {
  const app = new Hono<SessionEnv>();
  app.get('/', async (c) => {
    const { id, email, name } = c.var.user;
    const me = await readMe(id);
    c.header('cache-control', 'no-store');
    return c.json({ user: { id, email, name }, person: me.person, household: me.household });
  });
  return app;
}
