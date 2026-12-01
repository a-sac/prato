import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import {
  authRequest,
  COOKIE_NAME,
  createTestAuthApp,
  sessionCookie,
  USER_A,
  USER_B,
} from '../auth/test/harness.ts';
import { readMe } from '../db/me.ts';
import { createTestDb, type TestDb } from '../db/test/pglite.ts';
import { api, seedLinkedHouseholds, USER_C, type Household } from '../http/test/api.ts';

let t: TestDb;
let hh: Household;

beforeEach(async () => {
  t = await createTestDb();
  hh = await seedLinkedHouseholds(t.db);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await t.close();
});

type Who = 'a' | 'b' | 'c';
const USERS = { a: USER_A, b: USER_B, c: USER_C } as const;
const PERSON_NAME = { a: 'Pessoa A', b: 'Pessoa B', c: 'Pessoa C' } as const;

function tokenOf(cookie: string): string {
  return decodeURIComponent(cookie.slice(COOKIE_NAME.length + 1)).split('.')[0] ?? '';
}

function appOf(who: Who) {
  return who === 'c' ? hh.hc.app : hh.h.app;
}

function secretsOf(who: Who): string[] {
  const person = { a: hh.ids.personA, b: hh.ids.personB, c: hh.ids.personC }[who];
  return [
    hh.users[who],
    USERS[who].email,
    USERS[who].name,
    PERSON_NAME[who],
    person,
    tokenOf(hh.cookies[who]),
  ];
}

/** Every row of the given users across person, nutrition_profile, auth_user and auth_session. */
async function rowsOf(...who: Who[]): Promise<string> {
  const ids = who.map((w) => `'${hh.users[w]}'`).join(', ');
  const rows = await t.query(
    `select 'u' as k, to_jsonb(u) as r from auth_user u where id in (${ids})
     union all select 's', to_jsonb(s) from auth_session s where user_id in (${ids})
     union all select 'p', to_jsonb(p) from person p where user_id in (${ids})
     union all select 'n', to_jsonb(n) from nutrition_profile n
       join person p on p.id = n.person_id where p.user_id in (${ids})
     order by 1, 2`,
  );
  return JSON.stringify(rows);
}

describe('AC8 GET /api/me', () => {
  it('returns the caller and their person, no-store', async () => {
    const res = await api(hh.h.app, 'GET', '/api/me', { cookie: hh.cookies.a });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({
      user: { id: hh.users.a, email: USER_A.email, name: USER_A.name },
      person: { id: hh.ids.personA, displayName: 'Pessoa A' },
      household: { id: hh.ids.h1, name: 'Casa 1', role: 'owner' },
    });
  });

  it('returns person null for a user without a linked person', async () => {
    const d = { email: 'd@example.com', name: 'Pessoa D', password: 'senha-sintetica-D4' };
    const hd = createTestAuthApp(t.db, { allowedEmails: [d.email] });
    const cookie = sessionCookie(await hd.signUp(d)) ?? '';
    const res = await api(hd.app, 'GET', '/api/me', { cookie });
    const body = (await res.json()) as {
      person: unknown;
      household: unknown;
      user: { email: string };
    };
    expect(body.user.email).toBe(d.email);
    expect(body.person).toBeNull();
    expect(body.household).toBeNull();
  });

  it('readMe runs one query on person.user_id', async () => {
    const select = vi.spyOn(t.db, 'select');
    expect(await readMe(t.db, hh.users.b)).toEqual({
      person: { id: hh.ids.personB, displayName: 'Pessoa B' },
      household: { id: hh.ids.h1, name: 'Casa 1', role: 'partner' },
    });
    expect(select).toHaveBeenCalledOnce();
    expect(await readMe(t.db, '00000000-0000-4000-8000-000000000000')).toEqual({
      person: null,
      household: null,
    });
  });
});

describe('privacy: A and B in H1, C in H2', () => {
  it.each<[Who, Who[]]>([
    ['a', ['b', 'c']],
    ['b', ['a', 'c']],
    ['c', ['a', 'b']],
  ])("%s's /api/me holds only their own data", async (who, others) => {
    const text = await (
      await api(appOf(who), 'GET', '/api/me', { cookie: hh.cookies[who] })
    ).text();
    for (const own of secretsOf(who).slice(0, 5)) expect(text).toContain(own);
    for (const other of others) {
      for (const secret of secretsOf(other)) expect(text).not.toContain(secret);
    }
    expect(text).not.toContain(tokenOf(hh.cookies[who]));
  });

  it("A's requests leave B's and C's rows unchanged", async () => {
    const before = await rowsOf('b', 'c');
    const requests = [
      () => api(hh.h.app, 'GET', '/api/me', { cookie: hh.cookies.a }),
      () => api(hh.h.app, 'GET', `/api/me?userId=${hh.users.b}`, { cookie: hh.cookies.a }),
      () =>
        api(hh.h.app, 'GET', '/api/me', {
          cookie: hh.cookies.a,
          headers: { 'x-user-id': hh.users.c, 'x-person-id': hh.ids.personC },
        }),
      () =>
        api(hh.h.app, 'POST', '/api/me', { cookie: hh.cookies.a, body: { userId: hh.users.b } }),
      () =>
        api(hh.h.app, 'POST', '/api/me', { cookie: hh.cookies.a, origin: 'https://evil.example' }),
      () => api(hh.hc.app, 'GET', '/api/me', { cookie: hh.cookies.a }),
      () => authRequest(hh.h.app, 'POST', '/sign-out', {}, { cookie: hh.cookies.a }),
    ];
    for (const send of requests) {
      await send();
      expect(await rowsOf('b', 'c')).toBe(before);
    }
  });

  it("the allowlist revocation of A deletes only A's sessions", async () => {
    const before = await rowsOf('b', 'c');
    const onlyB = createTestAuthApp(t.db, { allowedEmails: [USER_B.email] });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect((await api(onlyB.app, 'GET', '/api/me', { cookie: hh.cookies.a })).status).toBe(401);
    expect(await rowsOf('b', 'c')).toBe(before);
    const [a] = await t.query<{ n: number }>(
      `select count(*)::int as n from auth_session where user_id = '${hh.users.a}'`,
    );
    expect(a?.n).toBe(0);
  });

  it('logs no email, name, cookie, token, IP or Origin across AC1-AC4 and AC8', async () => {
    const spies: MockInstance[] = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation(() => undefined),
    );
    const ip = '203.0.113.91';
    const evil = 'https://evil-origin.example';
    const xff = { 'x-forwarded-for': ip };
    const value = hh.cookies.a.slice(COOKIE_NAME.length + 1);
    const tampered = `${COOKIE_NAME}=${value.slice(0, 5)}${value[5] === 'x' ? 'y' : 'x'}${value.slice(6)}`;
    for (const who of ['a', 'b', 'c'] as const) {
      await api(appOf(who), 'GET', '/api/me', { cookie: hh.cookies[who], headers: xff });
    }
    await api(hh.h.app, 'GET', '/api/me', { headers: xff });
    await api(hh.h.app, 'GET', '/api/me', { cookie: tampered, headers: xff });
    await api(hh.h.app, 'POST', '/api/me', { cookie: hh.cookies.a, origin: evil, headers: xff });
    await api(hh.h.app, 'POST', '/api/auth/sign-out', {
      cookie: hh.cookies.b,
      origin: evil,
      headers: xff,
    });
    await api(hh.h.app, 'GET', `/api/me?userId=${hh.users.b}`, {
      cookie: hh.cookies.a,
      headers: { ...xff, 'x-person-id': hh.ids.personB },
    });
    const onlyB = createTestAuthApp(t.db, { allowedEmails: [USER_B.email] });
    await api(onlyB.app, 'GET', '/api/me', { cookie: hh.cookies.a, headers: xff });

    const logged = JSON.stringify(spies.flatMap((s) => s.mock.calls));
    expect(logged).toBe('[["session_revoked_not_allowlisted"]]');
    for (const who of ['a', 'b', 'c'] as const) {
      for (const secret of [...secretsOf(who), hh.cookies[who]]) {
        expect(logged).not.toContain(secret);
      }
    }
    for (const secret of [ip, evil, tampered]) expect(logged).not.toContain(secret);
  });
});
