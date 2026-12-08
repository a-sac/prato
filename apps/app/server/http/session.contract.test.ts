import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.ts';
import { createAuth } from '../auth/auth.ts';
import { parseAuthConfig } from '../auth/config.ts';
import {
  authRequest,
  COOKIE_NAME,
  createTestAuthApp,
  ORIGIN,
  sessionCookie,
  TEST_AUTH_CONFIG,
  USER_A,
  USER_B,
} from '../auth/test/harness.ts';
import { createTestDb, type TestDb } from '../db/test/pglite.ts';
import { REVOKED_LOG_CODE, requireSession, type SessionEnv } from './session.ts';
import { api, seedLinkedHouseholds, type Household } from './test/api.ts';
import { testFoods } from '../foods/test/foods.ts';

const UNAUTHENTICATED = '{"error":"unauthenticated"}';

let t: TestDb;
let hh: Household;

beforeEach(async () => {
  t = await createTestDb();
  hh = await seedLinkedHouseholds(t.db);
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await t.close();
});

async function sessionsOf(userId: string): Promise<number> {
  const [r] = await t.query<{ n: number }>(
    `select count(*)::int as n from auth_session where user_id = '${userId}'`,
  );
  return r?.n ?? -1;
}

async function expectUnauthenticated(res: Response) {
  expect(res.status).toBe(401);
  expect(res.headers.get('cache-control')).toBe('no-store');
  expect(await res.text()).toBe(UNAUTHENTICATED);
}

describe('AC1 requireSession', () => {
  it('sets c.var.user to exactly { id, email, name }', async () => {
    const auth = createAuth(t.db, TEST_AUTH_CONFIG);
    const probe = new Hono<SessionEnv>();
    probe.use('*', requireSession(auth, TEST_AUTH_CONFIG));
    probe.get('/probe', (c) => c.json({ keys: Object.keys(c.var.user), user: c.var.user }));
    const res = await probe.request(`${ORIGIN}/probe`, { headers: { cookie: hh.cookies.a } });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { keys: string[]; user: unknown };
    expect(body.keys.sort()).toEqual(['email', 'id', 'name']);
    expect(body.user).toEqual({ id: hh.users.a, email: USER_A.email, name: USER_A.name });
  });

  it('GET /api/me with a valid cookie answers 200 no-store', async () => {
    const res = await api(hh.h.app, 'GET', '/api/me', { cookie: hh.cookies.a });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('no, tampered, forged, expired and signed-out cookies all get the same 401', async () => {
    const value = hh.cookies.a.slice(COOKIE_NAME.length + 1);
    const tampered = `${COOKIE_NAME}=${value.slice(0, 5)}${value[5] === 'x' ? 'y' : 'x'}${value.slice(6)}`;
    const tokenB = decodeURIComponent(hh.cookies.b.slice(COOKIE_NAME.length + 1)).split('.')[0];
    const sigA = decodeURIComponent(value).split('.')[1];
    const forged = `${COOKIE_NAME}=${encodeURIComponent(`${tokenB ?? ''}.${sigA ?? ''}`)}`;
    for (const cookie of [undefined, tampered, forged, `${COOKIE_NAME}=`, 'other=1']) {
      await expectUnauthenticated(await api(hh.h.app, 'GET', '/api/me', { cookie }));
    }

    const out = await authRequest(hh.h.app, 'POST', '/sign-out', {}, { cookie: hh.cookies.a });
    expect(out.status).toBe(200);
    await expectUnauthenticated(await api(hh.h.app, 'GET', '/api/me', { cookie: hh.cookies.a }));
  });

  it('an expired session gets the same 401', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-01-01T00:00:00Z') });
    const h = createTestAuthApp(t.db);
    const cookie = sessionCookie(await h.signIn(USER_A)) ?? '';
    expect((await api(h.app, 'GET', '/api/me', { cookie })).status).toBe(200);
    vi.setSystemTime(new Date('2026-02-01T00:00:00Z'));
    await expectUnauthenticated(await api(h.app, 'GET', '/api/me', { cookie }));
  });

  it('answers 503 auth_unconfigured without touching the DB', async () => {
    const spies = (['select', 'insert', 'update', 'delete', 'execute'] as const).map((m) =>
      vi.spyOn(t.db, m),
    );
    const app = createApp({ commit: 'x', foods: testFoods, db: t.db, auth: null });
    for (const [method, cookie] of [
      ['GET', undefined],
      ['GET', hh.cookies.a],
      ['POST', hh.cookies.a],
    ] as const) {
      const res = await api(app, method, '/api/me', { ...(cookie ? { cookie } : {}) });
      expect(res.status).toBe(503);
      expect(await res.text()).toBe('{"error":"auth_unconfigured"}');
    }
    for (const s of spies) expect(s).not.toHaveBeenCalled();
  });

  it('slides the session after the update age and forwards the refreshed cookie', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-01-01T00:00:00Z') });
    const h = createTestAuthApp(t.db);
    const cookie = sessionCookie(await h.signIn(USER_A)) ?? '';
    const token = decodeURIComponent(cookie.slice(COOKIE_NAME.length + 1)).split('.')[0] ?? '';
    const expiry = async () => {
      const [r] = await t.query<{ e: Date }>(
        `select expires_at as e from auth_session where token = '${token}'`,
      );
      return new Date(r?.e ?? 0).getTime();
    };
    const first = await expiry();

    const fresh = await api(h.app, 'GET', '/api/me', { cookie });
    expect(fresh.status).toBe(200);
    expect(sessionCookie(fresh)).toBeNull();

    vi.setSystemTime(new Date('2026-01-02T00:00:01Z'));
    const res = await api(h.app, 'GET', '/api/me', { cookie });
    expect(res.status).toBe(200);
    expect(sessionCookie(res)).not.toBeNull();
    expect(await expiry()).toBeGreaterThan(first);
  });
});

describe('AC2 allowlist re-check', () => {
  it('revokes every session of a de-allowlisted user on their next request', async () => {
    const second = sessionCookie(await hh.h.signIn(USER_A)) ?? '';
    expect(await sessionsOf(hh.users.a)).toBe(2);
    const sessionsB = await sessionsOf(hh.users.b);
    const onlyB = createTestAuthApp(t.db, { allowedEmails: [USER_B.email] });
    const logs = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const res = await api(onlyB.app, 'GET', '/api/me', { cookie: hh.cookies.a });
    await expectUnauthenticated(res);
    const expired = res.headers.getSetCookie().find((c) => c.startsWith(`${COOKIE_NAME}=`));
    expect(expired).toMatch(/^__Secure-prato\.session_token=;/);
    expect(expired).toMatch(/Max-Age=0/i);
    expect(await sessionsOf(hh.users.a)).toBe(0);
    expect(logs.mock.calls).toEqual([[REVOKED_LOG_CODE]]);

    for (const cookie of [hh.cookies.a, second]) {
      expect(await (await hh.h.getSession(cookie)).text()).toBe('null');
    }
    expect(await sessionsOf(hh.users.b)).toBe(sessionsB);
    const b = await api(onlyB.app, 'GET', '/api/me', { cookie: hh.cookies.b });
    expect(b.status).toBe(200);
    expect(((await b.json()) as { user: { email: string } }).user.email).toBe(USER_B.email);
  });

  it('GET /api/auth/get-session as the first request after the switch returns null and revokes', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-01-01T00:00:00Z') });
    const h = createTestAuthApp(t.db);
    const cookie = sessionCookie(await h.signIn(USER_A)) ?? '';
    const second = sessionCookie(await h.signIn(USER_A)) ?? '';
    expect(await sessionsOf(hh.users.a)).toBe(3);
    const sessionsB = await sessionsOf(hh.users.b);
    // Past the update age: a served session would also be slid another 30 days.
    vi.setSystemTime(new Date('2026-01-02T00:00:01Z'));
    const onlyB = createTestAuthApp(t.db, { allowedEmails: [USER_B.email] });
    const logs = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const res = await onlyB.getSession(cookie);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('null');
    const expired = res.headers.getSetCookie().find((c) => c.startsWith(`${COOKIE_NAME}=`));
    expect(expired).toMatch(/Max-Age=0/i);
    expect(await sessionsOf(hh.users.a)).toBe(0);
    expect(logs.mock.calls).toEqual([[REVOKED_LOG_CODE]]);

    for (const c of [cookie, second, hh.cookies.a]) {
      expect(await (await onlyB.getSession(c)).text()).toBe('null');
      expect(await (await h.getSession(c)).text()).toBe('null');
    }
    expect(await sessionsOf(hh.users.b)).toBe(sessionsB);
    const b = await onlyB.getSession(hh.cookies.b);
    expect(((await b.json()) as { user: { email: string } }).user.email).toBe(USER_B.email);
  });

  it('matches the allowlist case- and whitespace-insensitively (011 helper)', async () => {
    const parsed = parseAuthConfig({
      BETTER_AUTH_SECRET: TEST_AUTH_CONFIG.secret,
      ALLOWED_EMAILS: ` ${USER_A.email.toUpperCase()} `,
    });
    if (!parsed.ok) throw new Error('config');
    const padded = createTestAuthApp(t.db, { allowedEmails: parsed.config.allowedEmails });
    expect((await api(padded.app, 'GET', '/api/me', { cookie: hh.cookies.a })).status).toBe(200);
    expect(await sessionsOf(hh.users.a)).toBe(1);
  });
});

describe('AC3 identity only from the session', () => {
  it('ignores user and person ids in query, headers and body', async () => {
    const plain = await (await api(hh.h.app, 'GET', '/api/me', { cookie: hh.cookies.a })).text();
    const variants = [
      api(hh.h.app, 'GET', `/api/me?userId=${hh.users.b}`, { cookie: hh.cookies.a }),
      api(hh.h.app, 'GET', '/api/me', {
        cookie: hh.cookies.a,
        headers: { 'x-user-id': hh.users.b, 'x-person-id': hh.ids.personB },
      }),
    ];
    for (const res of await Promise.all(variants)) expect(await res.text()).toBe(plain);
    expect(plain).toContain(hh.users.a);
    expect(plain).not.toContain(hh.users.b);
  });

  it('a body userId does not change c.var.user', async () => {
    const auth = createAuth(t.db, TEST_AUTH_CONFIG);
    const probe = new Hono<SessionEnv>();
    probe.use('*', requireSession(auth, TEST_AUTH_CONFIG));
    probe.post('/probe', (c) => c.json(c.var.user));
    const send = (body?: unknown) =>
      probe.request(`${ORIGIN}/probe`, {
        method: 'POST',
        headers: { cookie: hh.cookies.a, 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    const without = await (await send()).text();
    const withBody = await (await send({ userId: hh.users.b, personId: hh.ids.personB })).text();
    expect(withBody).toBe(without);
    expect(JSON.parse(without)).toEqual({
      id: hh.users.a,
      email: USER_A.email,
      name: USER_A.name,
    });
  });
});

describe('AC4 origin guard in the app', () => {
  function dbSpies() {
    return (['select', 'insert', 'update', 'delete', 'execute', 'transaction'] as const).map((m) =>
      vi.spyOn(t.db, m),
    );
  }

  it('rejects a foreign Origin on app and auth routes before any session or DB access', async () => {
    const h = createTestAuthApp(t.db);
    // Boot: the OAuth plugin seeds its resource row once per instance (013), before any request.
    await h.app.request(`${ORIGIN}/api/auth/get-session`);
    const spies = dbSpies();
    for (const [path, body] of [
      ['/api/me', undefined],
      ['/api/auth/sign-out', {}],
      ['/api/auth/sign-in/email', { email: USER_A.email, password: USER_A.password }],
      ['/api/nope', undefined],
    ] as const) {
      for (const opts of [
        { origin: 'https://evil.example' },
        { origin: null },
        { origin: 'null' },
        { origin: `${ORIGIN}/` },
        { headers: { 'sec-fetch-site': 'cross-site' } },
      ]) {
        const res = await api(h.app, 'POST', path, { cookie: hh.cookies.a, body, ...opts });
        expect(res.status).toBe(403);
        expect(res.headers.get('cache-control')).toBe('no-store');
        expect(await res.text()).toBe('{"error":"forbidden_origin"}');
        expect(res.headers.getSetCookie()).toEqual([]);
      }
    }
    for (const s of spies) expect(s).not.toHaveBeenCalled();
    expect(await sessionsOf(hh.users.a)).toBe(1);
  });

  it('passes a trusted same-origin mutation through to the session gate and the router', async () => {
    const res = await api(hh.h.app, 'POST', '/api/me', {
      cookie: hh.cookies.a,
      headers: { 'sec-fetch-site': 'same-origin' },
    });
    expect(res.status).toBe(404);
    await expectUnauthenticated(await api(hh.h.app, 'POST', '/api/me'));
  });

  it('keeps 011 sign-in and sign-out working from the trusted origin', async () => {
    expect((await hh.h.signIn(USER_B)).status).toBe(200);
    const out = await authRequest(hh.h.app, 'POST', '/sign-out', {}, { cookie: hh.cookies.b });
    expect(out.status).toBe(200);
  });

  it('unsafe methods fail closed with 503 when auth is unconfigured', async () => {
    const app = createApp({ commit: 'x', foods: testFoods, db: t.db, auth: null });
    for (const path of ['/api/auth/sign-in/email', '/api/me']) {
      const res = await api(app, 'POST', path, { body: { email: USER_A.email } });
      expect(res.status).toBe(503);
      expect(await res.text()).toBe('{"error":"auth_unconfigured"}');
    }
  });
});
