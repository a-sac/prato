import { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAuth } from '../auth/auth.ts';
import {
  createTestAuthApp,
  sessionCookie,
  TEST_AUTH_CONFIG,
  USER_A,
} from '../auth/test/harness.ts';
import { createTestDb, type TestDb } from '../db/test/pglite.ts';
import { originGuard, SAFE_METHODS } from './origin.ts';
import { PUBLIC_ROUTES, requireSession, type SessionEnv } from './session.ts';
import { api, type Requester } from './test/api.ts';

const UNAUTHENTICATED = '{"error":"unauthenticated"}';
const FORBIDDEN = '{"error":"forbidden_origin"}';
const PARAM = '00000000-0000-4000-8000-000000000000';

interface RouteLike {
  method: string;
  path: string;
}

/** Concrete request path for a registered route pattern. */
function concrete(path: string): string {
  return path.replace(/:[^/]+/g, PARAM).replace(/\*/g, 'x');
}

/**
 * AC5: every `/api` route outside PUBLIC_ROUTES answers 401 without a cookie, and every unsafe one
 * answers 403 with a valid cookie and a foreign Origin. Returns the routes that do not.
 */
async function uncovered(
  app: Requester & { routes: readonly RouteLike[] },
  cookie: string,
): Promise<string[]> {
  const failures: string[] = [];
  const routes: RouteLike[] = app.routes.filter((r) => r.path.startsWith('/api'));
  for (const r of routes) {
    if (PUBLIC_ROUTES.some((p) => p.method === r.method && p.path === r.path)) continue;
    const methods = r.method === 'ALL' ? ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] : [r.method];
    for (const method of methods) {
      const path = concrete(r.path);
      const anon = await api(app, method, path);
      if (anon.status !== 401 || (await anon.text()) !== UNAUTHENTICATED) {
        failures.push(`${method} ${r.path}: anonymous ${String(anon.status)}`);
      }
      if (SAFE_METHODS.includes(method)) continue;
      const foreign = await api(app, method, path, { cookie, origin: 'https://evil.example' });
      if (foreign.status !== 403 || (await foreign.text()) !== FORBIDDEN) {
        failures.push(`${method} ${r.path}: foreign origin ${String(foreign.status)}`);
      }
    }
  }
  return failures;
}

let t: TestDb;
let h: ReturnType<typeof createTestAuthApp>;
let cookie: string;

beforeAll(async () => {
  t = await createTestDb();
  h = createTestAuthApp(t.db);
  cookie = sessionCookie(await h.signUp(USER_A)) ?? '';
  // PGlite cold start plus a sign-up can exceed the default hook timeout under full-suite load.
}, 120_000);
afterAll(async () => {
  await t.close();
});

describe('AC5 deny by default', () => {
  it('PUBLIC_ROUTES is exactly health and the 011 auth mount', () => {
    expect(PUBLIC_ROUTES).toEqual([
      { method: 'GET', path: '/api/health' },
      { method: 'ALL', path: '/api/auth/*' },
    ]);
  });

  it('every registered public route exists, and /api/me is among the protected ones', () => {
    const registered = h.app.routes.map((r) => `${r.method} ${r.path}`);
    for (const p of PUBLIC_ROUTES) expect(registered).toContain(`${p.method} ${p.path}`);
    expect(registered).toContain('GET /api/me');
    // Spec 023b: the plan review routes are protected like every other app route.
    for (const r of [
      'GET /api/me/plan',
      'POST /api/me/plan/draft/edits',
      'POST /api/me/plan/draft/activate',
      'POST /api/me/plan/draft/discard',
    ])
      expect(registered).toContain(r);
  });

  it('every non-public /api route requires a session and a trusted Origin', async () => {
    expect(await uncovered(h.app, cookie)).toEqual([]);
  });

  it('flags a route registered without requireSession', async () => {
    const auth = createAuth(t.db, TEST_AUTH_CONFIG);
    const broken = new Hono<SessionEnv>().basePath('/api');
    broken.use('*', originGuard(TEST_AUTH_CONFIG));
    broken.get('/leak', (c) => c.json({ ok: true }));
    broken.post('/leak', (c) => c.json({ ok: true }));
    broken.use('*', requireSession(auth, TEST_AUTH_CONFIG));
    broken.get('/safe', (c) => c.json({ ok: true }));
    expect(await uncovered(broken, cookie)).toEqual([
      'GET /api/leak: anonymous 200',
      'POST /api/leak: anonymous 200',
    ]);
  });
});
