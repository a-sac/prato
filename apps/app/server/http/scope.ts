/**
 * Scope context for app routes (spec 012, AC2). Runs after `requireSession`: the scope comes only
 * from the session user, never from query, headers or body. Routes receive capabilities through
 * `c.var.sdb` (after `requireScope`) and `c.var.onboarding` (pre-scope operations); no route
 * `Variables` type contains `db`, and this module never holds it either: the composition root
 * passes closures built in `server/db` (ADR-051).
 */
import type { MiddlewareHandler } from 'hono';
import type { Grants, GrantsBinder } from '../db/oauth-grants.ts';
import type { Onboarding, OnboardingBinder } from '../db/onboarding.ts';
import type { ScopedDb, ScopeResolver } from '../db/scoped.ts';
import type { SessionVariables } from './session.ts';

export type { Onboarding } from '../db/onboarding.ts';

export interface ScopeVariables extends SessionVariables {
  /** Set only by `requireScope`; read it only on routes mounted behind it. */
  sdb: ScopedDb;
  /** Set only by `provideOnboarding`. */
  onboarding: Onboarding;
  /** Set only by `provideGrants` (013c): the session user's Claude connections. */
  grants: Grants;
}
export interface ScopeEnv {
  Variables: ScopeVariables;
}

function unconfigured(): never {
  throw new Error('db_unconfigured');
}

/** 403 `{ error: "no_household" }` when the session user has no person yet. */
export function requireScope(resolve: ScopeResolver | null): MiddlewareHandler<ScopeEnv> {
  return async (c, next) => {
    const sdb = await (resolve ?? unconfigured)(c.var.user.id);
    if (!sdb) {
      c.header('cache-control', 'no-store');
      return c.json({ error: 'no_household' }, 403);
    }
    c.set('sdb', sdb);
    await next();
  };
}

/** Binds the pre-scope operations to the session user. */
export function provideOnboarding(bind: OnboardingBinder | null): MiddlewareHandler<ScopeEnv> {
  return async (c, next) => {
    const { id, email, name } = c.var.user;
    c.set('onboarding', (bind ?? unconfigured)({ id, email, name }));
    await next();
  };
}

/** Binds the Claude connections (013c) to the session user; needs no household. */
export function provideGrants(bind: GrantsBinder | null): MiddlewareHandler<ScopeEnv> {
  return async (c, next) => {
    c.set('grants', (bind ?? unconfigured)(c.var.user.id));
    await next();
  };
}
