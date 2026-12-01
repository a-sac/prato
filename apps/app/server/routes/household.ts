/**
 * `POST /api/household` (create, pre-scope) and `GET /api/household` (behind `requireScope`), spec
 * 012 AC8–AC9, plus the owner's current invite (012a AC5). Data access only through
 * `c.var.onboarding` and `c.var.sdb`.
 */
import { Hono, type MiddlewareHandler } from 'hono';
import type { ScopeEnv } from '../http/scope.ts';

export interface HouseholdDeps {
  requireScope: MiddlewareHandler<ScopeEnv>;
  onboarding: MiddlewareHandler<ScopeEnv>;
}

const INVALID_BODY = Symbol('invalid_body');

async function readBody(req: Request): Promise<unknown> {
  const text = await req.text();
  if (text.trim() === '') return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return INVALID_BODY;
  }
}

export function householdRoutes({ requireScope, onboarding }: HouseholdDeps) {
  const app = new Hono<ScopeEnv>();

  app.post('/', onboarding, async (c) => {
    c.header('cache-control', 'no-store');
    const body = await readBody(c.req.raw);
    if (body === INVALID_BODY) return c.json({ code: 'INVALID_BODY' }, 400);
    const result = await c.var.onboarding.createHousehold(body);
    if (!result.ok) {
      return c.json({ code: result.code }, result.code === 'INVALID_HOUSEHOLD_NAME' ? 400 : 409);
    }
    return c.json({ household: result.household, me: result.me }, 201);
  });

  app.get('/', requireScope, async (c) => {
    const { sdb } = c.var;
    const [household, members, invite] = await Promise.all([
      sdb.household(),
      sdb.members(),
      sdb.invites.current(),
    ]);
    c.header('cache-control', 'no-store');
    return c.json({ household, members, invite });
  });

  return app;
}
