/**
 * `/api/me/plan-fit` (spec 025d, ADR-099): the caller's own plan-fit card state and summary, and
 * the card actions. Behind `requireSession` + `requireScope` (POST also behind the origin guard);
 * every read and write goes through `c.var.sdb.own` via `server/plan-fit/store.ts`, so there is no
 * person id in path, query or body (the strict body rejects one). `no-store` on every response.
 * Errors are code-only (`PLAN_FIT_INVALID`, `PLAN_FIT_CONFLICT`); nothing here logs a value.
 */
import { type IsoDate, PLAN_FIT_ACTIONS, type PlanFitAction } from '@prato/domain';
import { Hono, type MiddlewareHandler } from 'hono';
import { INVALID_BODY, jsonBodyLimit, readJsonBody } from '../http/body.ts';
import type { ScopeEnv } from '../http/scope.ts';
import { planFitActionFor, readPlanFit } from '../plan-fit/store.ts';

export const PLAN_FIT_BODY_LIMIT = 1024;

export interface PlanFitDeps {
  requireScope: MiddlewareHandler<ScopeEnv>;
  /** The household's calendar day (Europe/Lisbon), injected. */
  today: () => IsoDate;
}

/** `{ action }` and nothing else. */
function parseAction(raw: unknown): PlanFitAction | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const keys = Object.keys(raw);
  if (keys.length !== 1 || keys[0] !== 'action') return null;
  const a = (raw as { action: unknown }).action;
  return (PLAN_FIT_ACTIONS as readonly unknown[]).includes(a) ? (a as PlanFitAction) : null;
}

export function planFitRoutes({ requireScope, today }: PlanFitDeps) {
  const app = new Hono<ScopeEnv>();
  app.use('*', requireScope);
  app.use('*', async (c, next) => {
    c.header('cache-control', 'no-store');
    await next();
  });

  // The GET may write, but skips originGuard (which guards unsafe methods only): it records just
  // the caller's own deterministic observation for today, the same for any origin, as the spec
  // requires; it takes no input and cannot change the card state.
  app.get('/', async (c) => {
    const { enabled, view, summary } = await readPlanFit(c.var.sdb, today());
    return c.json({ enabled, view, summary });
  });

  app.post('/actions', jsonBodyLimit(PLAN_FIT_BODY_LIMIT), async (c) => {
    const body = await readJsonBody(c.req.raw);
    const action = body === INVALID_BODY ? null : parseAction(body);
    if (!action) return c.json({ code: 'PLAN_FIT_INVALID' }, 400);
    const r = await planFitActionFor(c.var.sdb, action, today());
    return r.ok ? c.json(r.value) : c.json({ code: 'PLAN_FIT_CONFLICT' }, 409);
  });

  return app;
}
