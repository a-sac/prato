import { inspect } from 'node:util';
import { DrizzleQueryError } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.ts';
import { testFoods } from '../foods/test/foods.ts';
import { createTestDb, type TestDb } from '../db/test/pglite.ts';
import { authOptions, SESSION_EXPIRES_IN_S, SESSION_UPDATE_AGE_S } from './auth.ts';
import { mountAuth } from './http.ts';
import {
  authRequest,
  COOKIE_NAME,
  createTestAuthApp,
  ORIGIN,
  sessionCookie,
  TEST_AUTH_CONFIG,
  USER_A,
  USER_B,
} from './test/harness.ts';

let t: TestDb;
beforeEach(async () => {
  t = await createTestDb();
});
afterEach(async () => {
  vi.useRealTimers();
  await t.close();
});

async function counts() {
  const [row] = await t.query<{ u: number; a: number; s: number }>(
    `select (select count(*)::int from auth_user) as u,
            (select count(*)::int from auth_account) as a,
            (select count(*)::int from auth_session) as s`,
  );
  return row;
}

/** Status, headers and body, for byte-identical comparisons. */
async function snapshot(res: Response) {
  return { status: res.status, headers: [...res.headers.entries()], body: await res.text() };
}

describe('AC2 unconfigured', () => {
  it('answers 503 auth_unconfigured on every auth path while health stays ok', async () => {
    const app = createApp({ commit: 'x', foods: testFoods, db: t.db, auth: null });
    for (const [m, p] of [
      ['POST', '/sign-up/email'],
      ['POST', '/sign-in/email'],
      ['GET', '/get-session'],
      ['GET', '/list-sessions'],
    ] as const) {
      const res = await authRequest(app, m, p, m === 'POST' ? USER_A : undefined);
      expect(res.status).toBe(503);
      expect(await res.text()).toBe('{"error":"auth_unconfigured"}');
    }
    const health = (await (await app.request('/api/health')).json()) as Record<string, unknown>;
    expect(health.status).toBe('ok');
    expect(health.auth).toBe('unconfigured');
  });
});

describe('AC3 sign-up allowlist', () => {
  it('normalizes a padded, mixed-case allowlisted email and sets a session cookie', async () => {
    const h = createTestAuthApp(t.db);
    const res = await h.signUp({ ...USER_A, email: 'A@Example.COM ' });
    expect(res.status).toBe(200);
    expect(sessionCookie(res)).not.toBeNull();
    expect(await t.query(`select email, name from auth_user`)).toEqual([
      { email: 'a@example.com', name: 'Pessoa A' },
    ]);
  });

  it('answers a non-allowlisted and an already-registered email byte-identically', async () => {
    const h = createTestAuthApp(t.db);
    expect((await h.signUp(USER_A)).status).toBe(200);
    const before = await counts();
    const outsider = await h.signUp({ ...USER_A, email: 'c@example.com' });
    const taken = await h.signUp({ ...USER_A, email: ' a@EXAMPLE.com' });
    const [x, y] = [await snapshot(outsider), await snapshot(taken)];
    expect(x).toEqual(y);
    expect(x.status).toBe(400);
    expect(x.body).toBe('{"code":"SIGN_UP_UNAVAILABLE"}');
    expect(x.headers.map(([k]) => k)).not.toContain('set-cookie');
    expect(await counts()).toEqual(before);
  });
});

describe('AC4 validation first', () => {
  const cases: [Record<string, unknown>, string][] = [
    [{ ...USER_A, email: 'not-an-email' }, 'INVALID_EMAIL'],
    [{ ...USER_A, email: 'c@example' }, 'INVALID_EMAIL'],
    [{ ...USER_A, password: 'short-pass' }, 'PASSWORD_TOO_SHORT'],
    [{ ...USER_A, password: 'p'.repeat(129) }, 'PASSWORD_TOO_LONG'],
    [{ ...USER_A, name: '   ' }, 'INVALID_NAME'],
    [{ ...USER_A, name: 'n'.repeat(61) }, 'INVALID_NAME'],
  ];

  it('returns the same code regardless of allowlist and DB state, before any hash', async () => {
    const withUsers = createTestAuthApp(t.db);
    expect((await withUsers.signUp(USER_A)).status).toBe(200);
    const t2 = await createTestDb();
    try {
      const empty = createTestAuthApp(t2.db, { allowedEmails: ['c@example.com'] });
      const hashesBefore = withUsers.calls.hash;
      for (const [body, code] of cases) {
        for (const path of ['/sign-up/email', '/sign-in/email']) {
          if (path === '/sign-in/email' && code === 'INVALID_NAME') continue;
          const a = await snapshot(await authRequest(withUsers.app, 'POST', path, body));
          const b = await snapshot(await authRequest(empty.app, 'POST', path, body));
          expect(a).toEqual(b);
          expect(a.status).toBe(400);
          expect(a.body).toBe(JSON.stringify({ code }));
        }
      }
      expect(withUsers.calls.hash).toBe(hashesBefore);
      expect(empty.calls).toEqual({ hash: 0, verify: 0 });
    } finally {
      await t2.close();
    }
  });
});

describe('AC5 sign-in', () => {
  it('signs in with an allowlisted email in any case', async () => {
    const h = createTestAuthApp(t.db);
    await h.signUp(USER_A);
    const res = await h.signIn({ ...USER_A, email: ' A@EXAMPLE.com ' });
    expect(res.status).toBe(200);
    expect(sessionCookie(res)).not.toBeNull();
  });

  it('answers unknown, wrong-password and de-allowlisted byte-identically with no cookie', async () => {
    const h = createTestAuthApp(t.db);
    await h.signUp(USER_A);
    await h.signUp(USER_B);
    const removed = createTestAuthApp(t.db, { allowedEmails: [USER_A.email] });
    const sessionsBefore = (await counts())?.s;
    const results = [
      await h.signIn({ email: 'c@example.com', password: USER_A.password }),
      await removed.signIn({ email: 'b@example.com', password: 'wrong-password-1' }),
      await h.signIn({ ...USER_A, password: 'wrong-password-1' }),
      await removed.signIn(USER_B),
    ];
    const snaps = await Promise.all(results.map(snapshot));
    for (const s of snaps) {
      expect(s).toEqual(snaps[0]);
      expect(s.headers.map(([k]) => k)).not.toContain('set-cookie');
    }
    expect(snaps[0]?.status).toBe(401);
    expect(snaps[0]?.body).toBe('{"code":"INVALID_EMAIL_OR_PASSWORD"}');
    expect((await counts())?.s).toBe(sessionsBefore);
  });
});

describe('AC6 timing', () => {
  it('every rejection path performs at least one hash or verify', async () => {
    const h = createTestAuthApp(t.db);
    await h.signUp(USER_A);
    const removed = createTestAuthApp(t.db, { allowedEmails: [USER_B.email] });
    const paths: [string, typeof h, () => Promise<Response>][] = [
      ['sign-up outsider', h, () => h.signUp({ ...USER_B, email: 'c@example.com' })],
      ['sign-up taken', h, () => h.signUp(USER_A)],
      ['sign-in outsider', h, () => h.signIn({ ...USER_A, email: 'c@example.com' })],
      ['sign-in no account', h, () => h.signIn(USER_B)],
      ['sign-in wrong password', h, () => h.signIn({ ...USER_A, password: 'wrong-password-1' })],
      ['sign-in de-allowlisted', removed, () => removed.signIn(USER_A)],
    ];
    for (const [label, app, run] of paths) {
      const before = app.calls.hash + app.calls.verify;
      const res = await run();
      expect(res.status, label).toBeGreaterThanOrEqual(400);
      expect(app.calls.hash + app.calls.verify, label).toBeGreaterThan(before);
    }
  });
});

describe('AC7 defence in depth', () => {
  it('user.create.before rejects a non-allowlisted email through internalAdapter.createUser', async () => {
    const h = createTestAuthApp(t.db);
    const ctx = await h.auth().$context;
    const created = await ctx.internalAdapter.createUser(
      { email: 'c@example.com', name: 'Pessoa C', emailVerified: false },
      { method: 'email-password' },
    );
    expect(created).toBeNull();
    expect((await counts())?.u).toBe(0);
  });

  it('session.create.before rejects sessions for users no longer allowlisted', async () => {
    const h = createTestAuthApp(t.db);
    await h.signUp(USER_A);
    const [row] = await t.query<{ id: string }>(`select id from auth_user`);
    const narrowed = createTestAuthApp(t.db, { allowedEmails: [USER_B.email] });
    const ctx = await narrowed.auth().$context;
    const before = (await counts())?.s;
    expect(await ctx.internalAdapter.createSession(row?.id ?? '')).toBeNull();
    expect((await counts())?.s).toBe(before);
    const same = await (await h.auth().$context).internalAdapter.createSession(row?.id ?? '');
    expect(same.userId).toBe(row?.id);
  });
});

describe('AC8 path allowlist', () => {
  it.each([
    ['GET', '/list-sessions'],
    ['POST', '/revoke-session'],
    ['POST', '/revoke-sessions'],
    ['POST', '/update-user'],
    ['POST', '/change-email'],
    ['POST', '/change-password'],
    ['POST', '/delete-user'],
    ['GET', '/list-accounts'],
    ['POST', '/request-password-reset'],
    ['POST', '/reset-password'],
    ['POST', '/sign-in/social'],
    ['GET', '/verify-email'],
    ['GET', '/sign-out'],
    ['POST', '/get-session'],
    ['GET', '/ok'],
  ])('%s %s is a JSON 404 even with a valid cookie', async (method, path) => {
    const h = createTestAuthApp(t.db);
    const cookie = sessionCookie(await h.signUp(USER_A)) ?? '';
    const res = await authRequest(h.app, method, path, method === 'POST' ? {} : undefined, {
      cookie,
    });
    expect(res.status).toBe(404);
    expect(await res.text()).toBe('{"error":"not_found"}');
    expect(res.headers.get('cache-control')).toBe('no-store');
  });
});

describe('AC9 cookies and sessions', () => {
  it('sets a secure, host-only, 30-day session cookie', async () => {
    const h = createTestAuthApp(t.db);
    const res = await h.signUp(USER_A);
    const raw = res.headers.getSetCookie().find((c) => c.startsWith(`${COOKIE_NAME}=`)) ?? '';
    const attrs = raw
      .split(';')
      .slice(1)
      .map((a) => a.trim().toLowerCase());
    expect(attrs.sort()).toEqual(
      ['httponly', 'max-age=2592000', 'path=/', 'samesite=lax', 'secure'].sort(),
    );
    expect(res.headers.getSetCookie()).toHaveLength(1);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('configures sliding 30-day sessions with a 1-day update age and no cookie cache', () => {
    const o = authOptions(t.db, TEST_AUTH_CONFIG, () => Promise.resolve(null));
    expect(SESSION_EXPIRES_IN_S).toBe(30 * 24 * 3600);
    expect(o.session).toMatchObject({
      expiresIn: SESSION_EXPIRES_IN_S,
      updateAge: SESSION_UPDATE_AGE_S,
      cookieCache: { enabled: false },
    });
    expect(SESSION_UPDATE_AGE_S).toBe(24 * 3600);
  });

  it('slides the session expiry after the update age', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-01-01T00:00:00Z') });
    const h = createTestAuthApp(t.db);
    const cookie = sessionCookie(await h.signUp(USER_A)) ?? '';
    const [first] = await t.query<{ e: Date }>(`select expires_at as e from auth_session`);
    vi.setSystemTime(new Date('2026-01-02T00:00:01Z'));
    const res = await h.getSession(cookie);
    expect(res.status).toBe(200);
    const [second] = await t.query<{ e: Date }>(`select expires_at as e from auth_session`);
    expect(new Date(second?.e ?? 0).getTime()).toBeGreaterThan(new Date(first?.e ?? 0).getTime());
  });

  it('sign-out deletes the session row and clears the cookie', async () => {
    const h = createTestAuthApp(t.db);
    const cookie = sessionCookie(await h.signUp(USER_A)) ?? '';
    expect((await counts())?.s).toBe(1);
    const res = await authRequest(h.app, 'POST', '/sign-out', {}, { cookie });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const cleared = res.headers.getSetCookie().find((c) => c.startsWith(`${COOKIE_NAME}=`));
    expect(cleared).toMatch(/Max-Age=0/i);
    expect((await counts())?.s).toBe(0);
    expect(await (await h.getSession(cookie)).text()).toBe('null');
  });
});

describe('AC10 CSRF', () => {
  it('rejects sign-in and sign-up from an untrusted Origin without creating a session', async () => {
    const h = createTestAuthApp(t.db);
    await h.signUp(USER_A);
    const before = await counts();
    for (const opts of [
      { origin: 'https://evil.example' },
      { headers: { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate' } },
      { origin: null, headers: { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate' } },
    ]) {
      const a = await h.signIn(USER_A, opts);
      const b = await h.signUp(USER_B, opts);
      const c = await h.signIn({ ...USER_A, email: 'c@example.com' }, opts);
      for (const r of [a, b, c]) {
        expect(r.status).toBe(403);
        expect(await r.json()).toEqual({ error: 'forbidden_origin' });
        expect(r.headers.getSetCookie()).toEqual([]);
      }
    }
    expect(await counts()).toEqual(before);
  });

  it("rejects sign-out with A's cookie from an untrusted Origin and keeps the session", async () => {
    const h = createTestAuthApp(t.db);
    const cookie = sessionCookie(await h.signUp(USER_A)) ?? '';
    const res = await authRequest(
      h.app,
      'POST',
      '/sign-out',
      {},
      { cookie, origin: 'https://evil.example' },
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'forbidden_origin' });
    const session = (await (await h.getSession(cookie)).json()) as { user: { email: string } };
    expect(session.user.email).toBe(USER_A.email);
  });

  it('rejects a cookie-bearing POST without Origin (origin guard)', async () => {
    const h = createTestAuthApp(t.db);
    const cookie = sessionCookie(await h.signUp(USER_A)) ?? '';
    const res = await authRequest(h.app, 'POST', '/sign-out', {}, { cookie, origin: null });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'forbidden_origin' });
    expect((await counts())?.s).toBe(1);
  });

  it('Better Auth itself also rejects an untrusted Origin (defence in depth)', async () => {
    const h = createTestAuthApp(t.db);
    const cookie = sessionCookie(await h.signUp(USER_A)) ?? '';
    const res = await h.auth().handler(
      new Request(`${ORIGIN}/api/auth/sign-out`, {
        method: 'POST',
        headers: {
          origin: 'https://evil.example',
          cookie,
          'content-type': 'application/json',
          'x-forwarded-for': '198.51.100.99',
        },
        body: '{}',
      }),
    );
    expect(res.status).toBe(403);
    expect((await counts())?.s).toBe(1);
  });

  it('no /api response carries Access-Control-Allow-Origin', async () => {
    const h = createTestAuthApp(t.db);
    const cookie = sessionCookie(await h.signUp(USER_A)) ?? '';
    const evil = { origin: 'https://evil.example' };
    const responses = [
      await h.signIn(USER_A, evil),
      await h.signIn(USER_A),
      await h.getSession(cookie, evil),
      await authRequest(h.app, 'OPTIONS', '/sign-in/email', undefined, {
        ...evil,
        headers: { 'access-control-request-method': 'POST' },
      }),
      await h.app.request(`${ORIGIN}/api/health`, { headers: evil }),
      await h.app.request(`${ORIGIN}/api/nope`, { headers: evil }),
    ];
    for (const r of responses) {
      for (const [k] of r.headers.entries()) expect(k).not.toMatch(/^access-control-/);
    }
  });
});

describe('AC11 rate limiting', () => {
  it('limits sign-in per IP across instances and recovers after the window', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-01-01T00:00:00Z') });
    const h = createTestAuthApp(t.db);
    await h.signUp(USER_A, { ip: '198.51.100.1' });
    const ip = '203.0.113.7';
    for (let i = 0; i < 5; i++) {
      expect((await h.signIn(USER_A, { ip })).status).toBe(200);
    }
    const limited = await h.signIn(USER_A, { ip });
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get('x-retry-after'))).toBeGreaterThan(0);
    expect(await limited.text()).toBe('{"code":"TOO_MANY_REQUESTS"}');
    expect(limited.headers.getSetCookie()).toEqual([]);

    expect((await h.signIn(USER_A, { ip: '203.0.113.8' })).status).toBe(200);

    const other = createTestAuthApp(t.db);
    expect((await other.signIn(USER_A, { ip })).status).toBe(429);

    vi.setSystemTime(new Date('2026-01-01T00:01:01Z'));
    expect((await other.signIn(USER_A, { ip })).status).toBe(200);
  });

  it('limits sign-up to 3 per hour per IP', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-01-01T00:00:00Z') });
    const h = createTestAuthApp(t.db);
    const ip = '203.0.113.9';
    for (let i = 0; i < 3; i++) {
      expect(
        (await h.signUp({ ...USER_A, email: `c${String(i)}@example.com` }, { ip })).status,
      ).toBe(400);
    }
    expect((await h.signUp(USER_A, { ip })).status).toBe(429);
    vi.setSystemTime(new Date('2026-01-01T00:59:00Z'));
    expect((await h.signUp(USER_A, { ip })).status).toBe(429);
    vi.setSystemTime(new Date('2026-01-01T01:00:01Z'));
    expect((await h.signUp(USER_A, { ip })).status).toBe(200);
  });

  it('applies 100 per 60 s to everything else', async () => {
    const o = authOptions(t.db, TEST_AUTH_CONFIG, () => Promise.resolve(null));
    expect(o.rateLimit).toEqual({
      enabled: true,
      storage: 'database',
      modelName: 'auth_rate_limit',
      window: 60,
      max: 100,
      customRules: {
        '/oauth2/register': { window: 60, max: 5 },
        '/sign-in/email': { window: 60, max: 5 },
        '/sign-up/email': { window: 3600, max: 3 },
      },
    });
    expect(o.advanced).toMatchObject({
      ipAddress: { ipAddressHeaders: ['x-forwarded-for'] },
      disableOriginCheck: false,
      disableCSRFCheck: false,
    });
    const h = createTestAuthApp(t.db);
    const ip = '203.0.113.10';
    for (let i = 0; i < 100; i++) {
      expect((await h.getSession(undefined, { ip })).status).toBe(200);
    }
    expect((await h.getSession(undefined, { ip })).status).toBe(429);
  });
});

describe('logging: database errors are logged as codes only', () => {
  const LEAK_EMAIL = 'leak-probe@example.com';
  const LEAK_TOKEN = 'synthetic-session-token-0123456789';

  function spyAllLogs() {
    return (['error', 'warn', 'log', 'info', 'debug'] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation(() => undefined),
    );
  }
  function logged(spies: ReturnType<typeof spyAllLogs>): string {
    return spies.map((s) => inspect(s.mock.calls, { depth: 10 })).join('\n');
  }

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('a DrizzleQueryError during sign-in logs no params and answers 500 internal', async () => {
    const cause = Object.assign(new Error('terminating connection'), { code: '57P01' });
    const failing = {
      hash: () => Promise.resolve('unused'),
      verify: () =>
        Promise.reject(
          new DrizzleQueryError('insert into "auth_session" ...', [LEAK_EMAIL, LEAK_TOKEN], cause),
        ),
    };
    const h = createTestAuthApp(t.db);
    expect((await h.signUp(USER_A)).status).toBe(200);
    const app = createApp({
      commit: 'test',
      foods: testFoods,
      db: t.db,
      auth: TEST_AUTH_CONFIG,
      authOptions: { password: failing },
    });
    const spies = spyAllLogs();
    const res = await authRequest(app, 'POST', '/sign-in/email', {
      email: USER_A.email,
      password: USER_A.password,
    });
    expect(res.status).toBe(500);
    expect(await res.text()).toBe('{"error":"internal"}');
    const out = logged(spies);
    expect(out).toContain('auth_internal:57P01');
    expect(out).not.toContain(LEAK_EMAIL);
    expect(out).not.toContain(LEAK_TOKEN);
    expect(out).not.toContain(USER_A.email);
  });

  it('a rate-limiter DB failure logs no key or IP and never reaches app.onError', async () => {
    const h = createTestAuthApp(t.db);
    await t.query('drop table auth_rate_limit');
    const ip = '203.0.113.77';
    const spies = spyAllLogs();
    const res = await h.signIn({ email: LEAK_EMAIL, password: USER_A.password }, { ip });
    expect(res.status).toBe(500);
    expect(await res.text()).toBe('{"error":"internal"}');
    const out = logged(spies);
    expect(out).toContain('auth_internal');
    expect(out).not.toContain(ip);
    expect(out).not.toContain(LEAK_EMAIL);
  });

  it('a non-DB thrown error logs plain auth_internal', async () => {
    const spies = spyAllLogs();
    const res = await mountAuth({
      gate: () => Promise.resolve(),
      sessionUserId: () => Promise.resolve(null),
      mcpResource: 'https://prato.example/mcp',
      refreshGrantAllowed: () => Promise.resolve(true),
      handler: () => Promise.reject(new Error(`boom ${LEAK_EMAIL}`)),
    }).request('/api/auth/get-session');
    expect(res.status).toBe(500);
    expect(spies.map((s) => s.mock.calls)).toEqual([[['auth_internal']], [], [], [], []]);
  });
});
