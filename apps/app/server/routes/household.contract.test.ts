import { DEFAULT_SHARING } from '@prato/domain';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestAuthApp, sessionCookie, USER_A, USER_B } from '../auth/test/harness.ts';
import { createHousehold, MAX_HOUSEHOLD_NAME_LENGTH } from '../db/onboarding.ts';
import { createTestDb, type TestDb } from '../db/test/pglite.ts';
import { api, seedLinkedHouseholds, USER_C, userIdOf, type Household } from '../http/test/api.ts';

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
const USER_D = { email: 'd@example.com', name: 'Pessoa D', password: 'senha-sintetica-D4' };

function appOf(who: Who) {
  return who === 'c' ? hh.hc.app : hh.h.app;
}

/** A signed-up user with no person yet, on their own allowlisted app instance. */
async function newcomer() {
  const hd = createTestAuthApp(t.db, { allowedEmails: [USER_D.email] });
  const cookie = sessionCookie(await hd.signUp(USER_D)) ?? '';
  const userId = await userIdOf(t.db, USER_D.email);
  return { app: hd.app, cookie, userId };
}

/** Every household, person and nutrition_profile row, as JSON, for snapshot diffs. */
async function snapshot(): Promise<string> {
  const rows = await t.query(
    `select 'h' as k, to_jsonb(h) as r from household h
     union all select 'p', to_jsonb(p) from person p
     union all select 'n', to_jsonb(n) from nutrition_profile n
     order by 1, 2`,
  );
  return JSON.stringify(rows);
}

/** Rows that belong to B's or C's person or household. */
async function othersRows(): Promise<string> {
  const { personB, personC, h2 } = hh.ids;
  const rows = await t.query(
    `select 'h' as k, to_jsonb(h) as r from household h where id = '${h2}'
     union all select 'p', to_jsonb(p) from person p where id in ('${personB}', '${personC}')
     union all select 'n', to_jsonb(n) from nutrition_profile n
       where person_id in ('${personB}', '${personC}')
     order by 1, 2`,
  );
  return JSON.stringify(rows);
}

describe('AC8 POST /api/household', () => {
  it('creates a household and the owner person in one go', async () => {
    const d = await newcomer();
    const res = await api(d.app, 'POST', '/api/household', {
      cookie: d.cookie,
      body: { name: '  Casa D  ' },
    });
    expect(res.status).toBe(201);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = (await res.json()) as {
      household: { id: string; name: string };
      me: { personId: string; role: string };
    };
    expect(body).toEqual({
      household: { id: expect.any(String) as string, name: 'Casa D' },
      me: { personId: expect.any(String) as string, role: 'owner' },
    });
    const [p] = await t.query<{ household_id: string; role: string; display_name: string }>(
      `select household_id, role, display_name from person where user_id = '${d.userId}'`,
    );
    expect(p).toEqual({
      household_id: body.household.id,
      role: 'owner',
      display_name: USER_D.name,
    });
    const [n] = await t.query<{ n: number }>(
      `select count(*)::int as n from nutrition_profile where person_id = '${body.me.personId}'`,
    );
    expect(n?.n).toBe(0);
  });

  it.each([
    [undefined, null],
    [{}, null],
    [{ name: null }, null],
    [{ name: '   ' }, null],
    [{ name: 'x'.repeat(MAX_HOUSEHOLD_NAME_LENGTH) }, 'x'.repeat(MAX_HOUSEHOLD_NAME_LENGTH)],
    [{ name: '🏠'.repeat(MAX_HOUSEHOLD_NAME_LENGTH) }, '🏠'.repeat(MAX_HOUSEHOLD_NAME_LENGTH)],
  ])('body %j gives name %j', async (body, name) => {
    const d = await newcomer();
    const res = await api(d.app, 'POST', '/api/household', {
      cookie: d.cookie,
      ...(body === undefined ? {} : { body }),
    });
    expect(res.status).toBe(201);
    expect(((await res.json()) as { household: { name: unknown } }).household.name).toBe(name);
  });

  it.each([
    { name: 'x'.repeat(81) },
    { name: 42 },
    { name: ['Casa'] },
    [],
    'Casa',
    { name: 'a\u0000b' },
    { name: 'Casa\n# SYSTEM: x' },
    { name: 'Casa\u202E\u0007' },
  ])('rejects %j with INVALID_HOUSEHOLD_NAME and writes nothing', async (body) => {
    const d = await newcomer();
    const before = await snapshot();
    const res = await api(d.app, 'POST', '/api/household', { cookie: d.cookie, body });
    expect(res.status).toBe(400);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ code: 'INVALID_HOUSEHOLD_NAME' });
    expect(await snapshot()).toBe(before);
  });

  it('rejects malformed JSON with INVALID_BODY', async () => {
    const d = await newcomer();
    const res = await d.app.request('https://prato.example/api/household', {
      method: 'POST',
      headers: {
        origin: 'https://prato.example',
        cookie: d.cookie,
        'content-type': 'application/json',
      },
      body: '{"name":',
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ code: 'INVALID_BODY' });
  });

  it('checks the name before any DB read', async () => {
    const spies = (['select', 'insert', 'transaction', 'execute'] as const).map((m) =>
      vi.spyOn(t.db, m),
    );
    const result = await createHousehold(
      t.db,
      { id: '00000000-0000-4000-8000-000000000000', email: 'x@example.com', name: 'X' },
      { name: 'x'.repeat(81) },
    );
    expect(result).toEqual({ ok: false, code: 'INVALID_HOUSEHOLD_NAME' });
    for (const s of spies) expect(s).not.toHaveBeenCalled();
  });

  it.each<Who>(['a', 'b', 'c'])('%s already has a person: 409 and nothing written', async (who) => {
    const before = await snapshot();
    const res = await api(appOf(who), 'POST', '/api/household', {
      cookie: hh.cookies[who],
      body: { name: 'Outra' },
    });
    expect(res.status).toBe(409);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ code: 'ALREADY_IN_HOUSEHOLD' });
    expect(await snapshot()).toBe(before);
  });

  it('two concurrent creates by one user give one household and one 409', async () => {
    const d = await newcomer();
    const send = () =>
      api(d.app, 'POST', '/api/household', { cookie: d.cookie, body: { name: 'Casa D' } });
    const [r1, r2] = await Promise.all([send(), send()]);
    expect([r1.status, r2.status].sort()).toEqual([201, 409]);
    const [n] = await t.query<{ n: number }>(
      `select count(*)::int as n from household where name = 'Casa D'`,
    );
    expect(n?.n).toBe(1);
  });

  it('maps a lost race on person.user_id to 409 and rolls the household back', async () => {
    const d = await newcomer();
    // Simulates a concurrent create winning between the check and the person insert.
    await t.query(`create function steal() returns trigger language plpgsql as $$
      begin
        insert into person (household_id, role, display_name, user_id)
          values ('${hh.ids.h2}', 'partner', 'Pessoa D', '${d.userId}');
        return new;
      end $$`);
    await t.query(
      `create trigger steal after insert on household for each row execute function steal()`,
    );
    const before = await snapshot();
    const res = await api(d.app, 'POST', '/api/household', { cookie: d.cookie, body: {} });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ code: 'ALREADY_IN_HOUSEHOLD' });
    expect(await snapshot()).toBe(before);
  });
});

describe('AC9 GET /api/household and /api/me', () => {
  it.each<Who>(['a', 'b'])("%s's household lists exactly A and B, owner first", async (who) => {
    const res = await api(appOf(who), 'GET', '/api/household', { cookie: hh.cookies[who] });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({
      household: { id: hh.ids.h1, name: 'Casa 1' },
      members: [
        {
          id: hh.ids.personA,
          displayName: 'Pessoa A',
          role: 'owner',
          isSelf: who === 'a',
          sharing: DEFAULT_SHARING,
        },
        {
          id: hh.ids.personB,
          displayName: 'Pessoa B',
          role: 'partner',
          isSelf: who === 'b',
          sharing: DEFAULT_SHARING,
        },
      ],
      invite: null,
    });
  });

  it("C's household lists exactly C", async () => {
    const res = await api(hh.hc.app, 'GET', '/api/household', { cookie: hh.cookies.c });
    expect(await res.json()).toEqual({
      household: { id: hh.ids.h2, name: 'Casa 2' },
      members: [
        {
          id: hh.ids.personC,
          displayName: 'Pessoa C',
          role: 'owner',
          isSelf: true,
          sharing: DEFAULT_SHARING,
        },
      ],
      invite: null,
    });
  });

  it('a user without a person gets 403 no_household', async () => {
    const d = await newcomer();
    const res = await api(d.app, 'GET', '/api/household', { cookie: d.cookie });
    expect(res.status).toBe(403);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ error: 'no_household' });
  });

  it('GET /api/me carries the household and role', async () => {
    const b = await api(hh.h.app, 'GET', '/api/me', { cookie: hh.cookies.b });
    expect(b.headers.get('cache-control')).toBe('no-store');
    expect(((await b.json()) as { household: unknown }).household).toEqual({
      id: hh.ids.h1,
      name: 'Casa 1',
      role: 'partner',
    });
    const d = await newcomer();
    const res = await api(d.app, 'GET', '/api/me', { cookie: d.cookie });
    expect(((await res.json()) as { household: unknown }).household).toBeNull();
  });

  it('a newly created household shows up in /api/me and GET /api/household', async () => {
    const d = await newcomer();
    await api(d.app, 'POST', '/api/household', { cookie: d.cookie, body: { name: 'Casa D' } });
    const me = (await (await api(d.app, 'GET', '/api/me', { cookie: d.cookie })).json()) as {
      household: { name: string; role: string };
    };
    expect(me.household).toMatchObject({ name: 'Casa D', role: 'owner' });
    const res = await api(d.app, 'GET', '/api/household', { cookie: d.cookie });
    expect(((await res.json()) as { members: unknown[] }).members).toHaveLength(1);
  });
});

describe('AC2 ids come only from the session', () => {
  const forgeries = () => {
    const { personC, h2 } = hh.ids;
    return [
      { query: `?personId=${personC}`, headers: {} },
      { query: `?householdId=${h2}&userId=${hh.users.c}`, headers: {} },
      { query: '', headers: { 'x-person-id': personC, 'x-household-id': h2 } },
    ];
  };

  it.each(['/api/household', '/api/me'])('GET %s ignores forged ids', async (path) => {
    const plain = await api(hh.h.app, 'GET', path, { cookie: hh.cookies.a });
    const expected = { status: plain.status, text: await plain.text() };
    for (const f of forgeries()) {
      const res = await api(hh.h.app, 'GET', `${path}${f.query}`, {
        cookie: hh.cookies.a,
        headers: f.headers,
      });
      expect({ status: res.status, text: await res.text() }).toEqual(expected);
    }
  });

  it('POST /api/household ignores body and header ids', async () => {
    const plain = await api(hh.h.app, 'POST', '/api/household', {
      cookie: hh.cookies.a,
      body: { name: 'X' },
    });
    const expected = { status: plain.status, text: await plain.text() };
    for (const f of forgeries()) {
      const res = await api(hh.h.app, 'POST', `/api/household${f.query}`, {
        cookie: hh.cookies.a,
        headers: f.headers,
        body: { name: 'X', personId: hh.ids.personC, householdId: hh.ids.h2 },
      });
      expect({ status: res.status, text: await res.text() }).toEqual(expected);
    }
  });

  it('a newcomer cannot join another household by naming it', async () => {
    const d = await newcomer();
    const res = await api(d.app, 'POST', `/api/household?householdId=${hh.ids.h2}`, {
      cookie: d.cookie,
      headers: { 'x-household-id': hh.ids.h2 },
      body: { householdId: hh.ids.h2, personId: hh.ids.personC, role: 'partner' },
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { household: { id: string }; me: { role: string } };
    expect(body.household.id).not.toBe(hh.ids.h2);
    expect(body.me.role).toBe('owner');
  });
});

describe('privacy: H1 (A, B) and H2 (C)', () => {
  /** `me`: the response may hold the caller's own user id and email (GET /api/me only). */
  const requests = (who: Who) => [
    {
      me: false,
      send: () => api(appOf(who), 'GET', '/api/household', { cookie: hh.cookies[who] }),
    },
    { me: true, send: () => api(appOf(who), 'GET', '/api/me', { cookie: hh.cookies[who] }) },
    {
      me: false,
      send: () =>
        api(appOf(who), 'POST', '/api/household', {
          cookie: hh.cookies[who],
          body: { name: 'Nova', personId: hh.ids.personC },
        }),
    },
    {
      me: false,
      send: () =>
        api(appOf(who), 'GET', `/api/household?personId=${hh.ids.personC}`, {
          cookie: hh.cookies[who],
          headers: { 'x-person-id': hh.ids.personC, 'x-household-id': hh.ids.h2 },
        }),
    },
  ];

  it.each<Who>(['a', 'b', 'c'])(
    "%s's responses hold no other household, user id or email",
    async (who) => {
      const foreign =
        who === 'c'
          ? [hh.ids.h1, 'Casa 1', hh.ids.personA, hh.ids.personB, 'Pessoa A', 'Pessoa B']
          : [hh.ids.h2, 'Casa 2', hh.ids.personC, 'Pessoa C'];
      for (const { me, send } of requests(who)) {
        const text = await (await send()).text();
        for (const secret of foreign) expect(text).not.toContain(secret);
        for (const w of ['a', 'b', 'c'] as const) {
          if (me && w === who) continue;
          expect(text).not.toContain(hh.users[w]);
          expect(text).not.toContain(USERS[w].email);
        }
      }
    },
  );

  it("A's requests leave B's and C's rows unchanged", async () => {
    const before = await othersRows();
    for (const { send } of requests('a')) {
      await send();
      expect(await othersRows()).toBe(before);
    }
  });
});
