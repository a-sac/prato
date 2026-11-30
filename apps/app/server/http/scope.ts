/**
 * Scope context for app routes (spec 012, AC2). Runs after `requireSession`: the scope comes only
 * from the session user, never from query, headers or body. Routes receive capabilities through
 * `c.var.sdb` (after `requireScope`) and `c.var.onboarding` (pre-scope operations); no route
 * `Variables` type contains `db`.
 */
import type { MiddlewareHandler } from 'hono';
import { type CreateHouseholdResult, createHousehold } from '../db/onboarding.ts';
import { resolveScope, type ScopedDb, scopedDb } from '../db/scoped.ts';
import type { SessionVariables } from './session.ts';

/** The trusted database handle, named without importing `Db` (db boundary, AC7). */
type TrustedDb = Parameters<typeof resolveScope>[0];

export interface Onboarding {
  createHousehold: (input: unknown) => Promise<CreateHouseholdResult>;
}

export interface ScopeVariables extends SessionVariables {
  /** Set only by `requireScope`; read it only on routes mounted behind it. */
  sdb: ScopedDb;
  /** Set only by `provideOnboarding`. */
  onboarding: Onboarding;
}
export interface ScopeEnv {
  Variables: ScopeVariables;
}

function unconfigured(): never {
  throw new Error('db_unconfigured');
}

/** 403 `{ error: "no_household" }` when the session user has no person yet. */
export function requireScope(db: TrustedDb | null): MiddlewareHandler<ScopeEnv> {
  return async (c, next) => {
    const d = db ?? unconfigured();
    const scope = await resolveScope(d, c.var.user.id);
    if (!scope) {
      c.header('cache-control', 'no-store');
      return c.json({ error: 'no_household' }, 403);
    }
    c.set('sdb', scopedDb(d, scope));
    await next();
  };
}

/** Binds the pre-scope operations to the session user. */
export function provideOnboarding(db: TrustedDb | null): MiddlewareHandler<ScopeEnv> {
  return async (c, next) => {
    const d = db ?? unconfigured();
    const { id, name } = c.var.user;
    c.set('onboarding', {
      createHousehold: (input) => createHousehold(d, { id, name }, input),
    });
    await next();
  };
}
