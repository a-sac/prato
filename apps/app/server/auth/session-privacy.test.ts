import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { createTestDb, type TestDb } from '../db/test/pglite.ts';
import {
  authRequest,
  COOKIE_NAME,
  createTestAuthApp,
  sessionCookie,
  USER_A,
  USER_B,
} from './test/harness.ts';

/** Household fixture: A and B both signed up (synthetic data only). */
let t: TestDb;
let h: ReturnType<typeof createTestAuthApp>;
let cookieA: string;
let cookieB: string;
let idB: string;
let tokenB: string;

const IP_A = '198.51.100.21';
const IP_B = '198.51.100.22';

function tokenOf(cookie: string): string {
  return decodeURIComponent(cookie.slice(COOKIE_NAME.length + 1)).split('.')[0] ?? '';
}
function signatureOf(cookie: string): string {
  return decodeURIComponent(cookie.slice(COOKIE_NAME.length + 1)).split('.')[1] ?? '';
}
function cookieFrom(token: string, signature: string): string {
  return `${COOKIE_NAME}=${encodeURIComponent(`${token}.${signature}`)}`;
}

/** Every row that belongs to B, serialized, to prove A's requests never touch it. */
async function rowsOfB(): Promise<string> {
  const rows = await t.query(
    `select 'u' as k, to_jsonb(u) as r from auth_user u where id = '${idB}'
     union all select 'a', to_jsonb(a) from auth_account a where user_id = '${idB}'
     union all select 's', to_jsonb(s) from auth_session s where user_id = '${idB}'
     order by 1, 2`,
  );
  return JSON.stringify(rows);
}

beforeEach(async () => {
  t = await createTestDb();
  h = createTestAuthApp(t.db);
  cookieA = sessionCookie(await h.signUp(USER_A, { ip: IP_A })) ?? '';
  cookieB = sessionCookie(await h.signUp(USER_B, { ip: IP_B })) ?? '';
  const [b] = await t.query<{ id: string }>(
    `select id from auth_user where email = 'b@example.com'`,
  );
  idB = b?.id ?? '';
  tokenB = tokenOf(cookieB);
  expect(cookieA).not.toBe('');
  expect(cookieB).not.toBe('');
});
afterEach(async () => {
  vi.restoreAllMocks();
  await t.close();
});

describe('session privacy between household members', () => {
  it("get-session with A's cookie returns only A, and B's rows are untouched", async () => {
    const before = await rowsOfB();
    const res = await h.getSession(cookieA);
    const text = await res.text();
    const body = JSON.parse(text) as { user: { email: string }; session: { userId: string } };
    expect(body.user.email).toBe(USER_A.email);
    expect(body.session.userId).not.toBe(idB);
    for (const secret of [idB, USER_B.email, USER_B.name, tokenB]) {
      expect(text).not.toContain(secret);
    }
    expect(await rowsOfB()).toBe(before);
  });

  it('no cookie, a tampered cookie, or B token with A signature all give null', async () => {
    const value = cookieA.slice(COOKIE_NAME.length + 1);
    const flipped = `${value.slice(0, 5)}${value[5] === 'x' ? 'y' : 'x'}${value.slice(6)}`;
    const forged = cookieFrom(tokenB, signatureOf(cookieA));
    for (const cookie of [undefined, `${COOKIE_NAME}=${flipped}`, forged]) {
      const res = await h.getSession(cookie);
      expect(res.status).toBe(200);
      expect(await res.text()).toBe('null');
    }
  });

  it("after A signs out, A's cookie is null while B's session still works", async () => {
    const before = await rowsOfB();
    const out = await authRequest(h.app, 'POST', '/sign-out', {}, { cookie: cookieA, ip: IP_A });
    expect(out.status).toBe(200);
    expect(await (await h.getSession(cookieA)).text()).toBe('null');
    expect(await rowsOfB()).toBe(before);
    const b = (await (await h.getSession(cookieB)).json()) as { user: { email: string } };
    expect(b.user.email).toBe(USER_B.email);
  });

  it('no auth response contains a password key or a password hash', async () => {
    const responses = [
      await h.signUp({ ...USER_A, email: 'c@example.com' }),
      await h.signIn(USER_A),
      await h.signIn({ ...USER_A, password: 'wrong-password-1' }),
      await h.getSession(cookieA),
      await h.getSession(cookieB),
      await authRequest(h.app, 'POST', '/sign-out', {}, { cookie: cookieA }),
    ];
    const [hashA] = await t.query<{ p: string }>(
      `select password as p from auth_account a join auth_user u on u.id = a.user_id
       where u.email = 'a@example.com'`,
    );
    expect(hashA?.p).toBeTruthy();
    for (const r of responses) {
      const text = await r.text();
      expect(text).not.toMatch(/"password"/i);
      expect(text).not.toContain(hashA?.p ?? '');
      expect(text).not.toContain(USER_A.password);
    }
  });

  it('logs no email, name, token or IP during sign-up, sign-in and their rejections', async () => {
    const spies: MockInstance[] = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation(() => undefined),
    );
    const t2 = await createTestDb();
    try {
      const fresh = createTestAuthApp(t2.db);
      const ip = '203.0.113.77';
      const ok = await fresh.signUp({ ...USER_A, email: ' A@Example.COM ' }, { ip });
      const token = tokenOf(sessionCookie(ok) ?? '');
      await fresh.signUp(USER_A, { ip });
      await fresh.signUp({ ...USER_B, email: 'c@example.com', name: 'Pessoa C' }, { ip });
      await fresh.signUp({ ...USER_B, password: 'short' }, { ip: '203.0.113.78' });
      await fresh.signIn(USER_A, { ip });
      await fresh.signIn({ ...USER_A, password: 'wrong-password-1' }, { ip });
      await fresh.signIn({ email: 'c@example.com', password: USER_A.password }, { ip });
      await fresh.signIn(USER_A, { ip: '203.0.113.79', origin: 'https://evil.example' });
      const logged = JSON.stringify(spies.flatMap((s) => s.mock.calls));
      for (const secret of [
        USER_A.email,
        USER_B.email,
        'c@example.com',
        'Example.COM',
        USER_A.name,
        USER_B.name,
        'Pessoa C',
        USER_A.password,
        token,
        ip,
        '203.0.113.78',
        '203.0.113.79',
      ]) {
        expect(logged).not.toContain(secret);
      }
    } finally {
      await t2.close();
    }
  });
});
