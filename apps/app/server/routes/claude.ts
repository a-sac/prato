/**
 * Claude connections (spec 013c), behind `requireSession` and the origin guard: `GET /api/me/claude`
 * lists the caller's connections; `DELETE /api/me/claude/:id` revokes one and `DELETE
 * /api/me/claude` revokes all (204). An unknown id and another user's id are the same 404, so the
 * route cannot probe other users' grants. Receives the bound `c.var.grants`, never `db`.
 */
import { Hono, type MiddlewareHandler } from 'hono';
import type { ScopeEnv } from '../http/scope.ts';

export interface ClaudeDeps {
  provideGrants: MiddlewareHandler<ScopeEnv>;
}

export function claudeRoutes({ provideGrants }: ClaudeDeps) {
  const app = new Hono<ScopeEnv>();
  app.use('*', provideGrants, async (c, next) => {
    await next();
    c.header('cache-control', 'no-store');
  });
  app.get('/', async (c) => c.json({ connections: await c.var.grants.list() }, 200));
  app.delete('/', async (c) => {
    await c.var.grants.revoke();
    return c.body(null, 204);
  });
  app.delete('/:id', async (c) => {
    if (!(await c.var.grants.revoke(c.req.param('id')))) {
      return c.json({ code: 'NOT_FOUND' }, 404);
    }
    return c.body(null, 204);
  });
  return app;
}
