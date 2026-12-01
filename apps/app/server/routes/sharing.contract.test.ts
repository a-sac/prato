/**
 * `PATCH /api/me/sharing` (spec 012b AC6, AC7, AC9 and the privacy ACs). PGlite through
 * `app.request()`; H1 = A (owner) + B (partner), H2 = C (owner).
 */
import { DEFAULT_SHARING, type SharingPrefs } from '@prato/domain';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestAuthApp, sessionCookie } from '../auth/test/harness.ts';
import { createTestDb, type TestDb } from '../db/test/pglite.ts';
import { api, seedLinkedHouseholds, type Household } from '../http/test/api.ts';

let t: TestDb;
let hh: Household;

beforeEach(async () => {
  t = await createTestDb();
  hh = await seedLinkedHouseholds(t.db);
});
afterEach(async () => {
  await t.close();
});

type Who = 'a' | 'b' | 'c';
const appOf = (who: Who) => (who === 'c' ? hh.hc.app : hh.h.app);
const personOf = (who: Who) => ({ a: hh.ids.personA, b: hh.ids.personB, c: hh.ids.personC })[who];

const SHARING_COLS = [
  'share_personal_meals',
  'share_portions',
  'share_plan',
  'share_goals',
  'share_logs',
  'share_supplements',
  'share_training',
  'share_measurements',
];

function patch(
  who: Who,
  body: unknown,
  extra: { query?: string; headers?: Record<string, string> } = {},
) {
  return api(appOf(who), 'PATCH', `/api/me/sharing${extra.query ?? ''}`, {
    cookie: hh.cookies[who],
    body,
    ...(extra.headers ? { headers: extra.headers } : {}),
  });
}

async function members(who: Who) {
  const res = await api(appOf(who), 'GET', '/api/household', { cookie: hh.cookies[who] });
  return ((await res.json()) as { members: { id: string; sharing: SharingPrefs }[] }).members;
}

/** Every household and person row as JSON, keyed by id. */
async function rows(): Promise<Map<string, Record<string, unknown>>> {
  const r = await t.query<{ id: string; r: Record<string, unknown> }>(
    `select id, to_jsonb(h) as r from household h union all select id, to_jsonb(p) from person p`,
  );
  return new Map(r.map((x) => [x.id, x.r]));
}

/** Ids whose row differs, and for each the changed column names. */
function diff(
  before: Map<string, Record<string, unknown>>,
  after: Map<string, Record<string, unknown>>,
) {
  const out: Record<string, string[]> = {};
  for (const [id, b] of before) {
    const a = after.get(id) ?? {};
    const cols = Object.keys(b).filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]));
    if (cols.length > 0) out[id] = cols.sort();
  }
  return out;
}

describe('AC6 members carry sharing prefs', () => {
  it.each<Who>(['a', 'b'])(
    '%s sees both members with default prefs and no user ids',
    async (who) => {
      const res = await api(appOf(who), 'GET', '/api/household', { cookie: hh.cookies[who] });
      const text = await res.text();
      const body = JSON.parse(text) as { members: Record<string, unknown>[] };
      expect(body.members).toHaveLength(2);
      for (const m of body.members) {
        expect(Object.keys(m).sort()).toEqual(['displayName', 'id', 'isSelf', 'role', 'sharing']);
        expect(m.sharing).toEqual(DEFAULT_SHARING);
      }
      for (const u of Object.values(hh.users)) expect(text).not.toContain(u);
      expect(text).not.toMatch(/@example\.com|created|updated|T\d\d:\d\d/);
    },
  );
});

describe('AC7 PATCH /api/me/sharing', () => {
  it('writes the given switches on the caller row only and returns the full prefs', async () => {
    const before = await rows();
    const res = await patch('b', { plan: true, measurements: 'trend', personalMeals: false });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const expected = {
      ...DEFAULT_SHARING,
      plan: true,
      measurements: 'trend',
      personalMeals: false,
    };
    expect(await res.json()).toEqual({ sharing: expected });
    const changed = diff(before, await rows());
    expect(changed).toEqual({
      [hh.ids.personB]: ['share_measurements', 'share_personal_meals', 'share_plan', 'updated_at'],
    });
    const a = await members('a');
    expect(a.find((m) => m.id === hh.ids.personB)?.sharing).toEqual(expected);
    expect(a.find((m) => m.id === hh.ids.personA)?.sharing).toEqual(DEFAULT_SHARING);
  });

  it('a later patch keeps the earlier switches', async () => {
    await patch('a', { goals: true, training: true });
    const res = await patch('a', { training: false, measurements: 'full' });
    expect(await res.json()).toEqual({
      sharing: { ...DEFAULT_SHARING, goals: true, measurements: 'full' },
    });
  });

  it.each([
    null,
    [],
    'plan',
    {},
    { personId: '00000000-0000-4000-8000-000000000001', diet: true },
    { plan: 'yes' },
    { measurements: 'all' },
    { plan: true, logs: 1 },
  ])('rejects %j with INVALID_SHARING and writes nothing', async (body) => {
    const before = await rows();
    const res = await patch('b', body);
    expect(res.status).toBe(400);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ code: 'INVALID_SHARING' });
    expect(diff(before, await rows())).toEqual({});
  });

  it('rejects malformed JSON with INVALID_SHARING', async () => {
    const res = await hh.h.app.request('https://prato.example/api/me/sharing', {
      method: 'PATCH',
      headers: {
        origin: 'https://prato.example',
        cookie: hh.cookies.b,
        'content-type': 'application/json',
      },
      body: '{"plan":',
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ code: 'INVALID_SHARING' });
  });

  it('a user without a person gets 403 no_household', async () => {
    const d = createTestAuthApp(t.db, { allowedEmails: ['d@example.com'] });
    const cookie =
      sessionCookie(
        await d.signUp({
          email: 'd@example.com',
          name: 'Pessoa D',
          password: 'senha-sintetica-D4',
        }),
      ) ?? '';
    const before = await rows();
    const res = await api(d.app, 'PATCH', '/api/me/sharing', { cookie, body: { plan: true } });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'no_household' });
    expect(diff(before, await rows())).toEqual({});
  });

  it('a cross-origin request gets 403 and writes nothing', async () => {
    const before = await rows();
    const res = await api(hh.h.app, 'PATCH', '/api/me/sharing', {
      cookie: hh.cookies.b,
      origin: 'https://evil.example',
      body: { plan: true },
    });
    expect(res.status).toBe(403);
    expect(diff(before, await rows())).toEqual({});
  });
});

describe('AC9 revocation', () => {
  it("B's next request reflects A's switch going on and then off", async () => {
    const planOf = async () =>
      (await members('b')).find((m) => m.id === hh.ids.personA)?.sharing.plan;
    expect(await planOf()).toBe(false);
    await patch('a', { plan: true, measurements: 'full' });
    expect(await planOf()).toBe(true);
    const off = await patch('a', { plan: false, measurements: 'off' });
    expect(off.status).toBe(200);
    expect(await planOf()).toBe(false);
    const a = (await members('b')).find((m) => m.id === hh.ids.personA);
    expect(a?.sharing).toEqual(DEFAULT_SHARING);
  });
});

describe('privacy', () => {
  it.each<Who>(['a', 'b', 'c'])(
    '%s: every PATCH changes only the caller person row',
    async (who) => {
      for (const body of [
        { plan: true },
        { measurements: 'full', supplements: true },
        { personalMeals: false, portions: false },
      ]) {
        const before = await rows();
        expect((await patch(who, body)).status).toBe(200);
        const changed = diff(before, await rows());
        expect(Object.keys(changed)).toEqual([personOf(who)]);
        for (const col of changed[personOf(who)] ?? []) {
          expect([...SHARING_COLS, 'updated_at']).toContain(col);
        }
      }
    },
  );

  it('forged person ids in body, query or header give a byte-identical response', async () => {
    const body = { plan: true, logs: true };
    const plain = await patch('b', body);
    const expected = { status: plain.status, text: await plain.text() };
    for (const target of [hh.ids.personA, hh.ids.personC]) {
      const forgeries = [
        { body: { ...body, personId: target }, extra: {} },
        { body, extra: { query: `?personId=${target}` } },
        { body, extra: { headers: { 'x-person-id': target } } },
      ];
      for (const f of forgeries) {
        const before = await rows();
        const res = await patch('b', f.body, f.extra);
        expect({ status: res.status, text: await res.text() }).toEqual(expected);
        const changed = Object.keys(diff(before, await rows()));
        expect(changed.every((id) => id === hh.ids.personB)).toBe(true);
      }
    }
    const [a] = await t.query<Record<string, unknown>>(
      `select ${SHARING_COLS.join(', ')} from person where id in ('${hh.ids.personA}', '${hh.ids.personC}')`,
    );
    expect(a).toMatchObject({ share_plan: false, share_logs: false });
  });

  it("no response holds another household's ids, names or prefs", async () => {
    await patch('c', { plan: true, goals: true, logs: true, measurements: 'full' });
    for (const who of ['a', 'b'] as const) {
      for (const res of [
        await patch(who, { training: true }),
        await api(hh.h.app, 'GET', '/api/household', { cookie: hh.cookies[who] }),
      ]) {
        const text = await res.text();
        for (const s of [hh.ids.h2, hh.ids.personC, 'Casa 2', 'Pessoa C']) {
          expect(text).not.toContain(s);
        }
        expect(text).not.toContain('"goals":true');
      }
    }
    const c = await (await patch('c', { training: true })).text();
    for (const s of [hh.ids.h1, hh.ids.personA, hh.ids.personB, 'Pessoa A', 'Pessoa B']) {
      expect(c).not.toContain(s);
    }
  });
});
