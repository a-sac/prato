/**
 * `GET`/`PATCH /api/me/portion` (spec 031b AC3, AC4 and privacy). PGlite through `app.request()`;
 * H1 = A (owner) + B (partner), H2 = C (owner).
 */
import { PREF_SCALES } from '@prato/domain';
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

const get = (who: Who) => api(appOf(who), 'GET', '/api/me/portion', { cookie: hh.cookies[who] });
const patch = (who: Who, body: unknown, query = '') =>
  api(appOf(who), 'PATCH', `/api/me/portion${query}`, { cookie: hh.cookies[who], body });

async function rows(): Promise<Map<string, string>> {
  const r = await t.query<{ id: string; r: unknown }>(
    `select id, to_jsonb(p) as r from person p order by id`,
  );
  return new Map(r.map((x) => [x.id, JSON.stringify(x.r)]));
}

describe('AC3 GET /api/me/portion', () => {
  it('a new person reads 1, no-store', async () => {
    const res = await get('a');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ portion: { scale: 1 } });
  });

  it.each([0.3, 7, -1])('a stored off-grid value %s reads 1', async (v) => {
    await t.query(`update person set portion_scale = ${String(v)} where id = '${idOf('a')}'`);
    expect(await (await get('a')).json()).toEqual({ portion: { scale: 1 } });
  });

  it('a stored NaN reads 1', async () => {
    await t.query(`update person set portion_scale = 'NaN' where id = '${idOf('a')}'`);
    expect(await (await get('a')).json()).toEqual({ portion: { scale: 1 } });
  });
});

describe('AC4 PATCH /api/me/portion', () => {
  it.each(PREF_SCALES.map((s) => [s]))('%s round-trips through PATCH then GET', async (s) => {
    const res = await patch('a', { scale: s });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ portion: { scale: s } });
    expect(await (await get('a')).json()).toEqual({ portion: { scale: s } });
  });

  it("changes only the caller's row, and only portion_scale/updated_at", async () => {
    const before = await rows();
    await patch('a', { scale: 1.5 });
    const after = await rows();
    expect(after.get(idOf('b'))).toBe(before.get(idOf('b')));
    expect(after.get(idOf('c'))).toBe(before.get(idOf('c')));
    const b = JSON.parse(before.get(idOf('a')) ?? '{}') as Record<string, unknown>;
    const a = JSON.parse(after.get(idOf('a')) ?? '{}') as Record<string, unknown>;
    const changed = Object.keys(a).filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]));
    expect(changed.sort()).toEqual(['portion_scale', 'updated_at']);
  });

  it.each<[string, unknown]>([
    ['0.25', { scale: 0.25 }],
    ['2.5', { scale: 2.5 }],
    ['3', { scale: 3 }],
    ['1.1', { scale: 1.1 }],
    ['string', { scale: '1' }],
    ['null', { scale: null }],
    ['empty', {}],
    ['extra key', { scale: 1, personId: 'x' }],
    ['array', [{ scale: 1 }]],
    ['null body', null],
  ])('rejects %s with INVALID_PORTION and writes nothing', async (_n, body) => {
    const before = await rows();
    const res = await patch('a', body);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ code: 'INVALID_PORTION' });
    expect(await rows()).toEqual(before);
  });

  it('rejects malformed JSON', async () => {
    const before = await rows();
    const res = await hh.h.app.request('https://prato.example/api/me/portion', {
      method: 'PATCH',
      headers: {
        origin: 'https://prato.example',
        cookie: hh.cookies.a,
        'content-type': 'application/json',
      },
      body: '{"scale":',
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ code: 'INVALID_PORTION' });
    expect(await rows()).toEqual(before);
  });

  it('ignores a person id in the query: the session person is written', async () => {
    await patch('a', { scale: 2 }, `?personId=${idOf('b')}`);
    expect(await (await get('b')).json()).toEqual({ portion: { scale: 1 } });
    expect(await (await get('a')).json()).toEqual({ portion: { scale: 2 } });
  });

  it('unauthenticated gets 401', async () => {
    expect((await api(hh.h.app, 'GET', '/api/me/portion')).status).toBe(401);
    expect((await api(hh.h.app, 'PATCH', '/api/me/portion', { body: { scale: 1 } })).status).toBe(
      401,
    );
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
      const res = await api(d.app, method, '/api/me/portion', {
        cookie,
        ...(method === 'PATCH' ? { body: { scale: 1 } } : {}),
      });
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: 'no_household' });
    }
  });

  it('a cross-origin PATCH gets 403 and writes nothing', async () => {
    const before = await rows();
    const res = await api(hh.h.app, 'PATCH', '/api/me/portion', {
      cookie: hh.cookies.a,
      origin: 'https://evil.example',
      body: { scale: 2 },
    });
    expect(res.status).toBe(403);
    expect(await rows()).toEqual(before);
  });
});

describe('privacy', () => {
  it('GET /api/household member keys are unchanged after B sets 2 and carry no portion', async () => {
    const read = async () =>
      JSON.stringify(
        await (await api(hh.h.app, 'GET', '/api/household', { cookie: hh.cookies.a })).json(),
      );
    const before = await read();
    await patch('b', { scale: 2 });
    const after = await read();
    expect(after).toBe(before);
    expect(after).not.toMatch(/portionScale|portion_scale|"portion"|"scale"/);
  });
});
