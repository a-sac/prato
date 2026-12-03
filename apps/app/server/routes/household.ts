/**
 * `POST /api/household` (create, pre-scope), `GET /api/household` (spec 012 AC8–AC9, plus the
 * owner's current invite, 012a AC5) and `PATCH /api/household` (owner rename, spec 012b AC8), the
 * last two behind `requireScope`. Data access only through `c.var.onboarding` and `c.var.sdb`.
 */
import { can } from '@prato/domain';
import { Hono, type MiddlewareHandler } from 'hono';
import { INVALID_BODY, readJsonBody } from '../http/body.ts';
import type { ScopeEnv } from '../http/scope.ts';
import { parseHouseholdName } from '../db/onboarding.ts';

export interface HouseholdDeps {
  requireScope: MiddlewareHandler<ScopeEnv>;
  onboarding: MiddlewareHandler<ScopeEnv>;
}

export function householdRoutes({ requireScope, onboarding }: HouseholdDeps) {
  const app = new Hono<ScopeEnv>();

  app.post('/', onboarding, async (c) => {
    c.header('cache-control', 'no-store');
    const body = await readJsonBody(c.req.raw);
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

  app.patch('/', requireScope, async (c) => {
    const { sdb } = c.var;
    c.header('cache-control', 'no-store');
    // Role first, before reading the body or touching the DB (AC8.1).
    if (!can(sdb.scope.role, 'renameHousehold')) return c.json({ code: 'FORBIDDEN_ROLE' }, 403);
    const body = await readJsonBody(c.req.raw);
    const invalid = () => c.json({ code: 'INVALID_HOUSEHOLD_NAME' }, 400);
    if (typeof body !== 'object' || body === null || Array.isArray(body)) return invalid();
    if (!Object.hasOwn(body, 'name')) return invalid();
    const name = parseHouseholdName(body);
    if (name === undefined) return invalid();
    const result = await sdb.renameHousehold(name);
    if (!result.ok) {
      return result.code === 'FORBIDDEN_ROLE' ? c.json({ code: 'FORBIDDEN_ROLE' }, 403) : invalid();
    }
    return c.json({ household: result.value }, 200);
  });

  return app;
}
