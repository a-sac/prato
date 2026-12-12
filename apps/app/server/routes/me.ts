/**
 * `GET /api/me` (spec 011a AC8, 012 AC9), behind `requireSession`, and `PATCH /api/me/sharing`
 * (spec 012b AC7), behind `requireScope`. Receives bound capabilities and never imports `db`, so the
 * route layer cannot run unscoped queries (012 AC7).
 */
import { parseLeftoverPref, parsePortionPref, parseSharingPatch } from '@prato/domain';
import { Hono, type MiddlewareHandler } from 'hono';
import type { Me } from '../db/me.ts';
import { readJsonBody } from '../http/body.ts';
import type { ScopeEnv } from '../http/scope.ts';

export interface MeDeps {
  readMe: (userId: string) => Promise<Me>;
  requireScope: MiddlewareHandler<ScopeEnv>;
}

export function meRoutes({ readMe, requireScope }: MeDeps) {
  const app = new Hono<ScopeEnv>();
  app.get('/', async (c) => {
    const { id, email, name } = c.var.user;
    const me = await readMe(id);
    c.header('cache-control', 'no-store');
    return c.json({ user: { id, email, name }, person: me.person, household: me.household });
  });

  // Sharing switches are app-only (not settable over MCP) and write only the caller's own row.
  app.patch('/sharing', requireScope, async (c) => {
    c.header('cache-control', 'no-store');
    const patch = parseSharingPatch(await readJsonBody(c.req.raw));
    if (!patch.ok) return c.json({ code: 'INVALID_SHARING' }, 400);
    const sharing = await c.var.sdb.setSharing(patch.value);
    return c.json({ sharing }, 200);
  });

  // Usual portion (031b): the caller's own row only, no id in path, query or body; app-only.
  app.get('/portion', requireScope, async (c) => {
    c.header('cache-control', 'no-store');
    return c.json({ portion: await c.var.sdb.portionPref() }, 200);
  });
  app.patch('/portion', requireScope, async (c) => {
    c.header('cache-control', 'no-store');
    const pref = parsePortionPref(await readJsonBody(c.req.raw));
    if (!pref.ok) return c.json({ code: 'INVALID_PORTION' }, 400);
    return c.json({ portion: await c.var.sdb.setPortionPref(pref.value) }, 200);
  });

  // Reheated leftovers (032b): the caller's own row only, no id anywhere; app-only.
  app.get('/leftovers', requireScope, async (c) => {
    c.header('cache-control', 'no-store');
    return c.json({ leftovers: await c.var.sdb.leftoverPref() }, 200);
  });
  app.patch('/leftovers', requireScope, async (c) => {
    c.header('cache-control', 'no-store');
    const pref = parseLeftoverPref(await readJsonBody(c.req.raw));
    if (!pref.ok) return c.json({ code: 'INVALID_LEFTOVERS' }, 400);
    return c.json({ leftovers: await c.var.sdb.setLeftoverPref(pref.value) }, 200);
  });
  return app;
}
