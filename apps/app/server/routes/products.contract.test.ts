/**
 * Contract tests for `/api/products` and `recordBought` (spec 041c). Synthetic data only:
 * H1 = A (owner) + B (partner), H2 = C. Fixed clock: Wednesday 2026-12-02 (Lisbon), whose week
 * starts on Monday 2026-11-30.
 */
import { PRODUCT_BOUNDS } from '@prato/domain';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MAX_BODY_BYTES } from './products.ts';
import { retryOnUnique } from '../db/errors.ts';
import { scopedDb } from '../db/scoped.ts';
import { createTestDb, type TestDb } from '../db/test/pglite.ts';
import { scopeForPerson } from '../db/test/scope.ts';
import { api, type Household, seedLinkedHouseholds } from '../http/test/api.ts';
import { recordBought } from '../products/usage.ts';

let now = new Date('2026-12-02T10:00:00Z');
let t: TestDb;
let hh: Household;

beforeEach(async () => {
  now = new Date('2026-12-02T10:00:00Z');
  t = await createTestDb();
  hh = await seedLinkedHouseholds(t.db, { app: { clock: () => now } });
});
afterEach(async () => {
  await t.close();
});

const a = () => ({ app: hh.h.app, cookie: hh.cookies.a });
const b = () => ({ app: hh.h.app, cookie: hh.cookies.b });
const c = () => ({ app: hh.hc.app, cookie: hh.cookies.c });
type Who = ReturnType<typeof a>;

const json = async <T = Record<string, unknown>>(res: Response) => (await res.json()) as T;
const post = (who: Who, name: unknown) =>
  api(who.app, 'POST', '/api/products', { cookie: who.cookie, body: { name } });
const patch = (who: Who, key: string, body: unknown) =>
  api(who.app, 'PATCH', `/api/products/${encodeURIComponent(key)}`, { cookie: who.cookie, body });
const del = (who: Who, key: string) =>
  api(who.app, 'DELETE', `/api/products/${encodeURIComponent(key)}`, { cookie: who.cookie });
const list = async (who: Who) =>
  (
    await json<{
      products: { key: string; custom: unknown; usage: unknown; recurring: unknown }[];
    }>(await api(who.app, 'GET', '/api/products', { cookie: who.cookie }))
  ).products;

const MILK = 'food:leite-meio-gordo';

describe('POST /api/products', () => {
  it('returns an existing food without creating a row', async () => {
    const res = await post(a(), 'leite meio-gordo');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = await json<{ product: { key: string; source: string }; created: boolean }>(res);
    expect(body.created).toBe(false);
    expect(body.product).toMatchObject({ key: MILK, source: 'food', unit: 'ml' });
    expect(await list(a())).toEqual([]);
  });

  it('creates a custom product (201) and is idempotent', async () => {
    const res = await post(a(), '  Bolo sintético  ');
    expect(res.status).toBe(201);
    const body = await json<{
      product: { key: string; name: string; aisle: string; source: string };
      created: boolean;
    }>(res);
    expect(body.created).toBe(true);
    expect(body.product).toMatchObject({
      key: 'name:bolo sintetico',
      name: 'Bolo sintético',
      source: 'custom',
      unit: 'unit',
    });
    const again = await post(a(), 'bolo sintetico');
    expect(again.status).toBe(200);
    expect((await json<{ created: boolean }>(again)).created).toBe(false);
    const rows = await list(a());
    expect(rows).toHaveLength(1);
    expect(rows[0]?.custom).toMatchObject({ name: 'Bolo sintético' });
  });

  it('guesses the aisle from similar products', async () => {
    const res = await post(a(), 'Leite mag');
    const body = await json<{ product: { aisle: string } }>(res);
    expect(body.product.aisle).toBe('dairy');
  });

  it('rejects bad bodies and bad names', async () => {
    for (const body of [
      {},
      { name: 1 },
      { name: 'x', extra: 1 },
      { name: '' },
      { name: '   ' },
      { name: '!!!' },
      { name: 'x'.repeat(61) },
    ]) {
      const res = await api(a().app, 'POST', '/api/products', { cookie: a().cookie, body });
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect((await json<{ code: string }>(res)).code).toBe('INVALID_BODY');
    }
    const raw = await api(a().app, 'POST', '/api/products', {
      cookie: a().cookie,
      headers: { 'content-type': 'application/json' },
    });
    expect(raw.status).toBe(400);
  });

  it('restores an archived product, keeping its usage', async () => {
    await post(a(), 'Bolo sintético');
    const key = 'name:bolo sintetico';
    const sdb = scopedDb(t.db, await scopeForPerson(t.db, hh.ids.personA));
    await recordBought(sdb, [key], '2026-12-02');
    expect((await del(a(), key)).status).toBe(204);
    expect(await list(a())).toEqual([]);
    const res = await post(b(), 'bolo sintetico');
    expect(res.status).toBe(201);
    const rows = await list(a());
    expect(rows).toHaveLength(1);
    expect(rows[0]?.usage).toEqual({ freq: 1, lastWeek: '2026-11-30' });
  });

  it('answers 409 PRODUCT_LIMIT at the custom limit, also when restoring', async () => {
    await t.query(
      `insert into household_product (household_id, item_key, name, aisle)
       select '${hh.ids.h1}', 'name:p' || g, 'P' || g, 'other' from generate_series(1, ${String(PRODUCT_BOUNDS.customMax)}) g`,
    );
    const res = await post(a(), 'Mais um produto');
    expect(res.status).toBe(409);
    expect((await json<{ code: string }>(res)).code).toBe('PRODUCT_LIMIT');
    // Another household is unaffected.
    expect((await post(c(), 'Mais um produto')).status).toBe(201);
  });
});

describe('GET /api/products', () => {
  it('requires a session', async () => {
    const res = await api(hh.h.app, 'GET', '/api/products');
    expect(res.status).toBe(401);
  });

  it('returns live rows only, with usage and recurring', async () => {
    await post(a(), 'Bolo sintético');
    await post(a(), 'Pano sintético');
    await del(a(), 'name:pano sintetico');
    await patch(a(), MILK, { recurring: { everyWeeks: 2, qty: 1000 } });
    const rows = await list(a());
    expect(rows.map((r) => r.key)).toEqual([MILK, 'name:bolo sintetico']);
    expect(rows[0]).toEqual({
      key: MILK,
      custom: null,
      usage: { freq: 0, lastWeek: null },
      recurring: { everyWeeks: 2, qty: 1000, from: '2026-11-30' },
    });
  });
});

describe('PATCH /api/products/:key', () => {
  it('upserts recurring for a food and sets from to this Monday', async () => {
    const res = await patch(a(), MILK, { recurring: { everyWeeks: 1, qty: 1000 } });
    expect(res.status).toBe(200);
    expect(await json(res)).toMatchObject({
      key: MILK,
      recurring: { everyWeeks: 1, qty: 1000, from: '2026-11-30' },
    });
  });

  it('keeps from when only qty changes, resets it when everyWeeks changes or it is turned on again', async () => {
    await patch(a(), MILK, { recurring: { everyWeeks: 1, qty: 1000 } });
    now = new Date('2026-12-16T10:00:00Z');
    let r = await json<{ recurring: { from: string; qty: number } }>(
      await patch(a(), MILK, { recurring: { everyWeeks: 1, qty: 2000 } }),
    );
    expect(r.recurring).toMatchObject({ from: '2026-11-30', qty: 2000 });
    r = await json(await patch(a(), MILK, { recurring: { everyWeeks: 2, qty: 2000 } }));
    expect(r.recurring.from).toBe('2026-12-14');
    await patch(a(), MILK, { recurring: null });
    now = new Date('2026-12-30T10:00:00Z');
    r = await json(await patch(a(), MILK, { recurring: { everyWeeks: 2, qty: 2000 } }));
    expect(r.recurring.from).toBe('2026-12-28');
  });

  it('turns recurring off', async () => {
    await patch(a(), MILK, { recurring: { everyWeeks: 4, qty: 1000 } });
    const res = await patch(a(), MILK, { recurring: null });
    expect(res.status).toBe(200);
    expect((await json<{ recurring: unknown }>(res)).recurring).toBeNull();
  });

  it('changes the aisle of a custom product only', async () => {
    await post(a(), 'Bolo sintético');
    const ok = await patch(a(), 'name:bolo sintetico', { aisle: 'bakery' });
    expect(ok.status).toBe(200);
    expect((await json<{ custom: { aisle: string } }>(ok)).custom.aisle).toBe('bakery');
    for (const key of [MILK, 'name:detergente da loica']) {
      const res = await patch(a(), key, { aisle: 'bakery' });
      expect(res.status, key).toBe(400);
      expect((await json<{ code: string }>(res)).code).toBe('PRODUCT_NOT_CUSTOM');
    }
  });

  it('recurring works for a reference product', async () => {
    const res = await patch(a(), 'name:detergente da loica', {
      recurring: { everyWeeks: 4, qty: 1 },
    });
    expect(res.status).toBe(200);
  });

  it('answers 404 for an unknown or archived key', async () => {
    for (const key of ['food:nao-existe', 'name:nada', 'lixo']) {
      const res = await patch(a(), key, { recurring: null });
      expect(res.status, key).toBe(404);
      expect((await json<{ code: string }>(res)).code).toBe('PRODUCT_NOT_FOUND');
    }
    await post(a(), 'Bolo sintético');
    await del(a(), 'name:bolo sintetico');
    expect((await patch(a(), 'name:bolo sintetico', { aisle: 'bakery' })).status).toBe(404);
  });

  it('answers 400 INVALID_BODY with issues', async () => {
    const bad: unknown[] = [
      {},
      { other: 1 },
      { aisle: 'nope' },
      { recurring: 'x' },
      { recurring: { everyWeeks: 3, qty: 1000 } },
      { recurring: { everyWeeks: 1, qty: '1' } },
      { recurring: { everyWeeks: 1, qty: 0 } },
      { recurring: { everyWeeks: 1, qty: 30_000 } },
      { recurring: { everyWeeks: 1, qty: 1001.3 } },
      { recurring: { everyWeeks: 1, qty: 1000, from: '2026-01-05' } },
    ];
    for (const body of bad) {
      const res = await patch(a(), MILK, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect((await json<{ code: string }>(res)).code).toBe('INVALID_BODY');
    }
    const unitProduct = await patch(a(), 'name:detergente da loica', {
      recurring: { everyWeeks: 1, qty: 1.5 },
    });
    expect(unitProduct.status).toBe(400);
    expect((await json<{ issues: unknown[] }>(unitProduct)).issues).toHaveLength(1);
  });
});

describe('DELETE /api/products/:key', () => {
  it('archives a custom product and keeps its schedule for a restore', async () => {
    await post(a(), 'Bolo sintético');
    await patch(a(), 'name:bolo sintetico', { recurring: { everyWeeks: 1, qty: 2 } });
    expect((await del(a(), 'name:bolo sintetico')).status).toBe(204);
    expect(await list(a())).toEqual([]);
    const back = await post(a(), 'Bolo sintético');
    expect(back.status).toBe(201);
    expect((await list(a()))[0]?.recurring).toMatchObject({ everyWeeks: 1, qty: 2 });
  });

  it('answers 404 for foods, reference products, unknown and already archived keys', async () => {
    await post(a(), 'Bolo sintético');
    await del(a(), 'name:bolo sintetico');
    for (const key of [MILK, 'name:detergente da loica', 'name:nada', 'name:bolo sintetico']) {
      const res = await del(a(), key);
      expect(res.status, key).toBe(404);
    }
  });
});

describe('household isolation', () => {
  it('both members of one household see the same rows; another household sees none', async () => {
    await post(a(), 'Bolo sintético');
    await patch(a(), MILK, { recurring: { everyWeeks: 1, qty: 1000 } });
    expect(await list(b())).toEqual(await list(a()));
    expect(await list(a())).toHaveLength(2);
    expect(await list(c())).toEqual([]);
  });

  it('household C cannot patch, delete or restore household A rows', async () => {
    await post(a(), 'Bolo sintético');
    const key = 'name:bolo sintetico';
    expect((await patch(c(), key, { aisle: 'bakery' })).status).toBe(404);
    expect((await del(c(), key)).status).toBe(404);
    expect((await list(a()))[0]?.custom).toMatchObject({ aisle: 'other' });
    // C creating the same name makes its own row.
    expect((await post(c(), 'Bolo sintético')).status).toBe(201);
    await patch(c(), MILK, { recurring: { everyWeeks: 2, qty: 1000 } });
    expect(await list(a())).toHaveLength(1);
    expect(await list(c())).toHaveLength(2);
  });

  it('responses carry no person or household ids', async () => {
    await post(a(), 'Bolo sintético');
    const text = await (await api(a().app, 'GET', '/api/products', { cookie: a().cookie })).text();
    for (const id of [hh.ids.personA, hh.ids.personB, hh.ids.h1, hh.users.a]) {
      expect(text).not.toContain(id);
    }
  });
});

describe('recordBought', () => {
  const sdbOf = async (personId: string) => scopedDb(t.db, await scopeForPerson(t.db, personId));

  it('counts a known key once per week and ignores unknown keys', async () => {
    const sdb = await sdbOf(hh.ids.personA);
    expect(await recordBought(sdb, [MILK, MILK, 'food:nao-existe', 'lixo'], '2026-12-02')).toBe(1);
    expect(await recordBought(sdb, [MILK], '2026-12-04')).toBe(0);
    expect(await recordBought(sdb, [], '2026-12-04')).toBe(0);
    let row = (await list(a())).find((r) => r.key === MILK);
    expect(row?.usage).toEqual({ freq: 1, lastWeek: '2026-11-30' });
    expect(await recordBought(sdb, [MILK], '2026-12-09')).toBe(1);
    row = (await list(a())).find((r) => r.key === MILK);
    expect(row?.usage).toMatchObject({ lastWeek: '2026-12-07' });
    expect((row?.usage as { freq: number }).freq).toBeCloseTo(1.9, 5);
    expect(await list(c())).toEqual([]);
  });

  it('does not count archived custom products', async () => {
    await post(a(), 'Bolo sintético');
    await del(a(), 'name:bolo sintetico');
    const sdb = await sdbOf(hh.ids.personA);
    expect(await recordBought(sdb, ['name:bolo sintetico'], '2026-12-02')).toBe(0);
  });
});

describe('recordBought races', () => {
  it('two parallel calls on a key with no row both succeed and count once each', async () => {
    const s1 = scopedDb(t.db, await scopeForPerson(t.db, hh.ids.personA));
    const s2 = scopedDb(t.db, await scopeForPerson(t.db, hh.ids.personB));
    const res = await Promise.all([
      recordBought(s1, [MILK], '2026-12-02'),
      recordBought(s2, [MILK], '2026-12-02'),
    ]);
    expect(res[0] + res[1]).toBeGreaterThanOrEqual(1);
    const rows = await list(a());
    expect(rows.filter((r) => r.key === MILK)).toHaveLength(1);
  });

  it('retryOnUnique retries once on a unique violation and rethrows anything else', async () => {
    let calls = 0;
    const unique = Object.assign(new Error('dup'), { code: '23505' });
    expect(
      await retryOnUnique(() => {
        calls += 1;
        return calls === 1 ? Promise.reject(unique) : Promise.resolve('ok');
      }),
    ).toBe('ok');
    expect(calls).toBe(2);
    calls = 0;
    await expect(
      retryOnUnique(() => {
        calls += 1;
        return Promise.reject(unique);
      }),
    ).rejects.toBe(unique);
    expect(calls).toBe(2);
    await expect(retryOnUnique(() => Promise.reject(new Error('x')))).rejects.toThrow('x');
  });
});

describe('sessions, size and member writes', () => {
  it('requires a session for POST, PATCH and DELETE', async () => {
    const opts = { body: { name: 'x' } };
    expect((await api(hh.h.app, 'POST', '/api/products', opts)).status).toBe(401);
    expect(
      (await api(hh.h.app, 'PATCH', `/api/products/${MILK}`, { body: { recurring: null } })).status,
    ).toBe(401);
    expect((await api(hh.h.app, 'DELETE', `/api/products/${MILK}`)).status).toBe(401);
  });

  it('answers 413 PAYLOAD_TOO_LARGE for an oversized body', async () => {
    const big = { name: 'x'.repeat(MAX_BODY_BYTES + 1) };
    const res = await api(a().app, 'POST', '/api/products', { cookie: a().cookie, body: big });
    expect(res.status).toBe(413);
    expect((await json<{ code: string }>(res)).code).toBe('PAYLOAD_TOO_LARGE');
    const p = await patch(a(), MILK, { recurring: null, pad: 'x'.repeat(MAX_BODY_BYTES) });
    expect(p.status).toBe(413);
  });

  it('member B creates, patches and deletes; member A reads the result', async () => {
    expect((await post(b(), 'Bolo sintético')).status).toBe(201);
    expect((await patch(b(), 'name:bolo sintetico', { aisle: 'bakery' })).status).toBe(200);
    expect((await patch(b(), MILK, { recurring: { everyWeeks: 1, qty: 1000 } })).status).toBe(200);
    const rows = await list(a());
    expect(rows.map((r) => r.key)).toEqual([MILK, 'name:bolo sintetico']);
    expect(rows[1]?.custom).toMatchObject({ aisle: 'bakery' });
    expect((await del(b(), 'name:bolo sintetico')).status).toBe(204);
    expect((await list(a())).map((r) => r.key)).toEqual([MILK]);
  });

  it('decodes encoded characters in the key before lookup', async () => {
    // `food:x` with an encoded colon still resolves; an encoded slash or percent is just unknown.
    expect((await patch(a(), 'food:a/b', { recurring: null })).status).toBe(404);
    expect((await patch(a(), 'name:100%', { recurring: null })).status).toBe(404);
    const encodedColon = await api(a().app, 'PATCH', `/api/products/food%3Aleite-meio-gordo`, {
      cookie: a().cookie,
      body: { recurring: { everyWeeks: 1, qty: 1000 } },
    });
    expect(encodedColon.status).toBe(200);
  });
});

describe('archived custom row whose key became a reference key', () => {
  const KEY = 'name:amaciador';
  const seed = () =>
    t.query(
      `insert into household_product (household_id, item_key, name, aisle, archived_at, freq, last_week)
       values ('${hh.ids.h1}', '${KEY}', 'Amaciador', 'other', now(), 2, '2026-11-23')`,
    );

  it('PATCH operates on the household overlay (no 500) and GET lists one product', async () => {
    await seed();
    const res = await patch(a(), KEY, { recurring: { everyWeeks: 2, qty: 1 } });
    expect(res.status).toBe(200);
    const body = await json<{ custom: unknown; usage: unknown; recurring: unknown }>(res);
    expect(body.custom).toBeNull();
    expect(body.usage).toEqual({ freq: 2, lastWeek: '2026-11-23' });
    const rows = (await list(a())).filter((r) => r.key === KEY);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.recurring).toMatchObject({ everyWeeks: 2, qty: 1 });
    // The aisle stays the reference product's.
    expect((await patch(a(), KEY, { aisle: 'dairy' })).status).toBe(400);
  });

  it('recordBought credits the usage, which GET shows', async () => {
    await seed();
    const sdb = scopedDb(t.db, await scopeForPerson(t.db, hh.ids.personA));
    expect(await recordBought(sdb, [KEY], '2026-12-02')).toBe(1);
    const rows = (await list(a())).filter((r) => r.key === KEY);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.usage).toMatchObject({ lastWeek: '2026-11-30' });
    expect(rows[0]?.custom).toBeNull();
    expect((await list(c())).filter((r) => r.key === KEY)).toEqual([]);
  });
});
