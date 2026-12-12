/**
 * `GET`/`PATCH /api/me/leftovers` (spec 032b AC6 and privacy). PGlite through `app.request()`;
 * H1 = A (owner) + B (partner), H2 = C (owner).
 */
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
const idOf = (who: Who) => ({ a: hh.ids.personA, b: hh.ids.personB, c: hh.ids.personC })[who];

const get = (who: Who) => api(appOf(who), 'GET', '/api/me/leftovers', { cookie: hh.cookies[who] });
const patch = (who: Who, body: unknown, query = '') =>
  api(appOf(who), 'PATCH', `/api/me/leftovers${query}`, { cookie: hh.cookies[who], body });

async function rows(): Promise<Map<string, string>> {
  const r = await t.query<{ id: string; r: unknown }>(
    `select id, to_jsonb(p) as r from person p order by id`,
  );
  return new Map(r.map((x) => [x.id, JSON.stringify(x.r)]));
}

describe('AC6 GET /api/me/leftovers', () => {
  it('a new person reads true, no-store', async () => {
    const res = await get('a');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ leftovers: { eatsLeftovers: true } });
  });
});

describe('AC6 PATCH /api/me/leftovers', () => {
  it.each([[true], [false]])('%s round-trips through PATCH then GET', async (v) => {
    const res = await patch('a', { eatsLeftovers: v });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ leftovers: { eatsLeftovers: v } });
    expect(await (await get('a')).json()).toEqual({ leftovers: { eatsLeftovers: v } });
  });

  it("changes only the caller's row, and only eats_leftovers/updated_at", async () => {
    const before = await rows();
    await patch('a', { eatsLeftovers: false });
    const after = await rows();
    expect(after.get(idOf('b'))).toBe(before.get(idOf('b')));
    expect(after.get(idOf('c'))).toBe(before.get(idOf('c')));
    const b = JSON.parse(before.get(idOf('a')) ?? '{}') as Record<string, unknown>;
    const a = JSON.parse(after.get(idOf('a')) ?? '{}') as Record<string, unknown>;
    const changed = Object.keys(a).filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]));
    expect(changed.sort()).toEqual(['eats_leftovers', 'updated_at']);
  });

  it.each<[string, unknown]>([
    ['string', { eatsLeftovers: 'true' }],
    ['number', { eatsLeftovers: 1 }],
    ['null', { eatsLeftovers: null }],
    ['empty', {}],
    ['extra key', { eatsLeftovers: true, personId: 'x' }],
    ['array', [{ eatsLeftovers: true }]],
    ['null body', null],
  ])('rejects %s with INVALID_LEFTOVERS and writes nothing', async (_n, body) => {
    const before = await rows();
    const res = await patch('a', body);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ code: 'INVALID_LEFTOVERS' });
    expect(await rows()).toEqual(before);
  });

  it('rejects malformed JSON', async () => {
    const before = await rows();
    const res = await hh.h.app.request('https://prato.example/api/me/leftovers', {
      method: 'PATCH',
      headers: {
        origin: 'https://prato.example',
        cookie: hh.cookies.a,
        'content-type': 'application/json',
      },
      body: '{"eatsLeftovers":',
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ code: 'INVALID_LEFTOVERS' });
    expect(await rows()).toEqual(before);
  });

  it('ignores a person id in the query: the session person is written', async () => {
    await patch('a', { eatsLeftovers: false }, `?personId=${idOf('b')}`);
    expect(await (await get('b')).json()).toEqual({ leftovers: { eatsLeftovers: true } });
    expect(await (await get('a')).json()).toEqual({ leftovers: { eatsLeftovers: false } });
  });

  it('unauthenticated gets 401', async () => {
    expect((await api(hh.h.app, 'GET', '/api/me/leftovers')).status).toBe(401);
    expect(
      (await api(hh.h.app, 'PATCH', '/api/me/leftovers', { body: { eatsLeftovers: true } })).status,
    ).toBe(401);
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
    for (const method of ['GET', 'PATCH'] as const) {
      const res = await api(d.app, method, '/api/me/leftovers', {
        cookie,
        ...(method === 'PATCH' ? { body: { eatsLeftovers: true } } : {}),
      });
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: 'no_household' });
    }
  });

  it('a cross-origin PATCH gets 403 and writes nothing', async () => {
    const before = await rows();
    const res = await api(hh.h.app, 'PATCH', '/api/me/leftovers', {
      cookie: hh.cookies.a,
      origin: 'https://evil.example',
      body: { eatsLeftovers: false },
    });
    expect(res.status).toBe(403);
    expect(await rows()).toEqual(before);
  });
});

describe('privacy', () => {
  it('GET /api/household is unchanged after B turns it off and carries no preference', async () => {
    const read = async () =>
      JSON.stringify(
        await (await api(hh.h.app, 'GET', '/api/household', { cookie: hh.cookies.a })).json(),
      );
    const before = await read();
    await patch('b', { eatsLeftovers: false });
    const after = await read();
    expect(after).toBe(before);
    expect(after).not.toMatch(/eatsLeftovers|eats_leftovers|leftovers/);
  });
});
