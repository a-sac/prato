/**
 * `/api/me/food-prefs` (spec 028b AC6, ADR-110): the caller's own food preferences. App-only (no
 * MCP tool reads or writes them). Behind `requireSession` + `requireScope` (POST also behind the
 * origin guard); every read and write goes through `c.var.sdb.own` via `server/prefs/store.ts`, so
 * no route takes a person id (the strict body rejects one). `no-store` on every response. Errors
 * are codes and paths only; a stored doc that fails to load is a 500 logged as codes only.
 */
import { MAX_ISSUES } from '@prato/domain';
import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { jsonBodyLimit, readJsonObject } from '../http/body.ts';
import type { ScopeEnv } from '../http/scope.ts';
import {
  hasActivePlan,
  readFoodPrefs,
  StoredPrefsInvalid,
  writeFoodPrefsOps,
} from '../prefs/store.ts';

export const PREFS_BODY_LIMIT = 16 * 1024;

export interface PrefsDeps {
  requireScope: MiddlewareHandler<ScopeEnv>;
  /** The food catalog: an excluded food must be one of its ids. */
  isFood: (foodId: string) => boolean;
}

type C = Context<ScopeEnv>;

const BAD_BODY = { code: 'PREFS_INVALID', issues: [{ code: 'badShape', path: 'body' }] } as const;

/** A stored document that fails to load: 500, logged as codes only, never overwritten. */
async function guarded(c: C, run: () => Promise<Response>): Promise<Response> {
  try {
    return await run();
  } catch (e) {
    if (!(e instanceof StoredPrefsInvalid)) throw e;
    console.error(['prefs_doc_invalid', ...e.codes].join(':'));
    return c.json({ error: 'internal' }, 500);
  }
}

export function prefsRoutes({ requireScope, isFood }: PrefsDeps) {
  const app = new Hono<ScopeEnv>();
  app.use('*', async (c, next) => {
    c.header('cache-control', 'no-store');
    await next();
  });
  app.use('*', requireScope);

  // GET never writes: no row answers the defaults at `rev: 0`.
  app.get('/', (c) =>
    guarded(c, async () => {
      const { sdb } = c.var;
      const [{ prefs, rev }, planSlots] = await Promise.all([
        readFoodPrefs(sdb),
        hasActivePlan(sdb),
      ]);
      return c.json({ prefs, rev, planSlots });
    }),
  );

  app.post('/ops', jsonBodyLimit(PREFS_BODY_LIMIT), (c) =>
    guarded(c, async () => {
      // Strict body: `{ ops }` and nothing else (no person or household id is ever accepted).
      const body = await readJsonObject(c.req.raw);
      const keys = body ? Object.keys(body) : [];
      if (!body || keys.length !== 1 || keys[0] !== 'ops') return c.json(BAD_BODY, 400);
      const r = await writeFoodPrefsOps(c.var.sdb, body.ops, isFood);
      if (r.ok) return c.json({ prefs: r.prefs, rev: r.rev });
      if (r.code === 'conflict') return c.json({ code: 'PREFS_CONFLICT' }, 409);
      const issues = r.issues.slice(0, MAX_ISSUES).map(({ code, path }) => ({ code, path }));
      return c.json({ code: 'PREFS_INVALID', issues }, 400);
    }),
  );

  return app;
}
