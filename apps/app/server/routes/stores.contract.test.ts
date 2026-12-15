/**
 * Contract tests for `/api/stores` and the 060b tables. Synthetic data only: H1 = A (owner) + B
 * (partner), H2 = C.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MAX_BODY_BYTES } from './stores.ts';
import { createTestDb, type TestDb } from '../db/test/pglite.ts';
import { api, type Household, seedLinkedHouseholds } from '../http/test/api.ts';

let t: TestDb;
let hh: Household;

beforeEach(async () => {
  t = await createTestDb();
  hh = await seedLinkedHouseholds(t.db);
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
  api(who.app, 'POST', '/api/stores', { cookie: who.cookie, body: { name } });
const patch = (who: Who, id: string, name: unknown) =>
  api(who.app, 'PATCH', `/api/stores/${id}`, { cookie: who.cookie, body: { name } });
const del = (who: Who, id: string) =>
  api(who.app, 'DELETE', `/api/stores/${id}`, { cookie: who.cookie });
const list = async (who: Who) =>
  (
    await json<{ stores: { id: string; name: string }[] }>(
      await api(who.app, 'GET', '/api/stores', { cookie: who.cookie }),
    )
  ).stores;
const create = async (who: Who, name: string) =>
  (await json<{ store: { id: string; name: string } }>(await post(who, name))).store;

const NOW = '2026-12-02';
async function seedProduct(storeId: string, household: string): Promise<string> {
  const rows = await t.query<{ id: string }>(
    `insert into store_product (household_id, store_id, item_key, unit, pack_size)
     values ('${household}', '${storeId}', 'food:leite-meio-gordo', 'ml', 1000) returning id`,
  );
  return rows[0]?.id ?? '';
}

describe('session and headers', () => {
  it('requires a session on every route', async () => {
    const id = '00000000-0000-4000-8000-000000000000';
    const calls: [string, string][] = [
      ['GET', '/api/stores'],
      ['POST', '/api/stores'],
      ['PATCH', `/api/stores/${id}`],
      ['DELETE', `/api/stores/${id}`],
      ['DELETE', `/api/stores/${id}/products/${id}`],
    ];
    for (const [m, p] of calls) {
      const res = await api(hh.h.app, m, p, {
        body: m === 'POST' || m === 'PATCH' ? {} : undefined,
      });
      expect(res.status, `${m} ${p}`).toBe(401);
    }
  });

  it('answers no-store and rejects an oversized body', async () => {
    const res = await api(a().app, 'GET', '/api/stores', { cookie: a().cookie });
    expect(res.headers.get('cache-control')).toBe('no-store');
    const big = await post(a(), 'x'.repeat(MAX_BODY_BYTES));
    expect(big.status).toBe(413);
  });
});

describe('POST /api/stores', () => {
  it('creates (201), is idempotent on the normalised name (200)', async () => {
    const res = await post(a(), '  Loja   Um ');
    expect(res.status).toBe(201);
    const body = await json<{ store: { id: string; name: string }; created: boolean }>(res);
    expect(body.created).toBe(true);
    expect(body.store.name).toBe('Loja Um');
    const again = await post(a(), 'loja um');
    expect(again.status).toBe(200);
    const body2 = await json<{ store: { id: string }; created: boolean }>(again);
    expect(body2.created).toBe(false);
    expect(body2.store.id).toBe(body.store.id);
    expect(await list(a())).toHaveLength(1);
  });

  it('rejects bad bodies with INVALID_BODY', async () => {
    for (const name of ['', '   ', '!!!', 'x'.repeat(41), 42, null]) {
      const res = await post(a(), name);
      expect(res.status, String(name)).toBe(400);
      expect((await json<{ code: string }>(res)).code).toBe('INVALID_BODY');
    }
    const extra = await api(a().app, 'POST', '/api/stores', {
      cookie: a().cookie,
      body: { name: 'Loja', extra: 1 },
    });
    expect(extra.status).toBe(400);
  });

  it('accepts exactly 40 characters', async () => {
    expect((await post(a(), 'x'.repeat(40))).status).toBe(201);
  });

  it('answers 409 STORE_LIMIT over 20 live stores, and archived ones do not count', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 20; i++) ids.push((await create(a(), `Loja ${String(i)}`)).id);
    const over = await post(a(), 'Loja extra');
    expect(over.status).toBe(409);
    expect((await json<{ code: string }>(over)).code).toBe('STORE_LIMIT');
    // An existing name is still answered, even at the limit.
    expect((await post(a(), 'Loja 3')).status).toBe(200);
    expect((await del(a(), ids[0] ?? '')).status).toBe(204);
    expect((await post(a(), 'Loja extra')).status).toBe(201);
    // Restoring at the limit is refused too.
    const restore = await post(a(), 'Loja 0');
    expect(restore.status).toBe(409);
  });

  it('restores an archived store with its products and prices', async () => {
    const s = await create(a(), 'Loja Um');
    const sp = await seedProduct(s.id, hh.ids.h1);
    await t.query(
      `insert into price_point (household_id, store_product_id, price_cents, observed_on, source, confidence)
       values ('${hh.ids.h1}', '${sp}', 99, '${NOW}', 'manual', 'high')`,
    );
    expect((await del(a(), s.id)).status).toBe(204);
    expect(await list(a())).toEqual([]);
    const back = await post(b(), 'LOJA UM');
    expect(back.status).toBe(200);
    expect((await json<{ store: { id: string } }>(back)).store.id).toBe(s.id);
    const [{ n }] = (await t.query<{ n: string }>(
      `select count(*) as n from price_point where store_product_id = '${sp}'`,
    )) as [{ n: string }];
    expect(Number(n)).toBe(1);
  });
});

describe('GET /api/stores', () => {
  it('lists live stores only, in pt-PT order, with { id, name } only', async () => {
    await create(a(), 'Zeta');
    await create(a(), 'Álamo');
    const gone = await create(a(), 'Beta');
    await del(a(), gone.id);
    const stores = await list(a());
    expect(stores.map((s) => s.name)).toEqual(['Álamo', 'Zeta']);
    expect(Object.keys(stores[0] ?? {}).sort()).toEqual(['id', 'name']);
  });
});

describe('PATCH /api/stores/:id', () => {
  it('renames (200), allows a case-only change, and answers a clash with 409', async () => {
    const one = await create(a(), 'Loja Um');
    await create(a(), 'Loja Dois');
    const ok = await patch(a(), one.id, 'Loja Uno');
    expect(ok.status).toBe(200);
    expect((await json<{ store: { name: string } }>(ok)).store.name).toBe('Loja Uno');
    expect((await patch(a(), one.id, 'LOJA UNO')).status).toBe(200);
    const clash = await patch(a(), one.id, 'loja dois');
    expect(clash.status).toBe(409);
    expect((await json<{ code: string }>(clash)).code).toBe('STORE_NAME_TAKEN');
  });

  it('answers 409 STORE_NAME_ARCHIVED for a clash with an archived store, which POST restores', async () => {
    const old = await create(a(), 'Lidl');
    await del(a(), old.id);
    const one = await create(a(), 'Loja Um');
    const clash = await patch(a(), one.id, 'lidl');
    expect(clash.status).toBe(409);
    expect((await json<{ code: string }>(clash)).code).toBe('STORE_NAME_ARCHIVED');
    expect((await list(a())).map((s) => s.name)).toEqual(['Loja Um']);
  });

  it('answers 404 STORE_NOT_FOUND for unknown, malformed, archived ids; 400 for a bad body', async () => {
    const one = await create(a(), 'Loja Um');
    for (const id of ['00000000-0000-4000-8000-000000000000', 'nope']) {
      const res = await patch(a(), id, 'Outra');
      expect(res.status).toBe(404);
      expect((await json<{ code: string }>(res)).code).toBe('STORE_NOT_FOUND');
    }
    expect((await patch(a(), one.id, '')).status).toBe(400);
    await del(a(), one.id);
    expect((await patch(a(), one.id, 'Outra')).status).toBe(404);
  });
});

describe('DELETE routes', () => {
  it('archives a store (204), keeps its rows, and a second delete is 404', async () => {
    const s = await create(a(), 'Loja Um');
    const sp = await seedProduct(s.id, hh.ids.h1);
    expect((await del(a(), s.id)).status).toBe(204);
    expect((await del(a(), s.id)).status).toBe(404);
    const rows = await t.query<{ n: string }>(
      `select count(*) as n from store_product where id = '${sp}'`,
    );
    expect(Number(rows[0]?.n)).toBe(1);
  });

  it('archives a store product (204); unknown, repeated and wrong-store ids are 404', async () => {
    const s1 = await create(a(), 'Loja Um');
    const s2 = await create(a(), 'Loja Dois');
    const sp = await seedProduct(s1.id, hh.ids.h1);
    const path = (store: string, id: string) =>
      api(a().app, 'DELETE', `/api/stores/${store}/products/${id}`, { cookie: a().cookie });
    expect((await path(s2.id, sp)).status).toBe(404);
    expect((await path(s1.id, sp)).status).toBe(204);
    expect((await path(s1.id, sp)).status).toBe(404);
    expect((await path(s1.id, 'nope')).status).toBe(404);
    const rows = await t.query<{ archived_at: string | null }>(
      `select archived_at from store_product where id = '${sp}'`,
    );
    expect(rows[0]?.archived_at).not.toBeNull();
  });
});

describe('household isolation', () => {
  it('B of the same household sees and edits the same rows; household 2 sees none', async () => {
    const s = await create(a(), 'Loja Um');
    expect((await list(b())).map((x) => x.id)).toEqual([s.id]);
    expect((await patch(b(), s.id, 'Loja B')).status).toBe(200);
    expect((await list(a()))[0]?.name).toBe('Loja B');
    expect(await list(c())).toEqual([]);
  });

  it('household 2 gets 404 for household 1 ids and leaves the rows unchanged', async () => {
    const s = await create(a(), 'Loja Um');
    const sp = await seedProduct(s.id, hh.ids.h1);
    const snapshot = async () =>
      JSON.stringify([
        await t.query(`select * from store order by id`),
        await t.query(`select * from store_product order by id`),
      ]);
    const before = await snapshot();
    expect((await patch(c(), s.id, 'Invadida')).status).toBe(404);
    expect((await del(c(), s.id)).status).toBe(404);
    const dp = await api(c().app, 'DELETE', `/api/stores/${s.id}/products/${sp}`, {
      cookie: c().cookie,
    });
    expect(dp.status).toBe(404);
    expect(await snapshot()).toBe(before);
    // The same name in household 2 is its own store.
    const own = await post(c(), 'Loja Um');
    expect(own.status).toBe(201);
    expect((await json<{ store: { id: string } }>(own)).store.id).not.toBe(s.id);
  });

  it('no response carries a person id or member name', async () => {
    const s = await create(a(), 'Loja Um');
    const bodies = [
      await (await api(a().app, 'GET', '/api/stores', { cookie: a().cookie })).text(),
      await (await post(a(), 'Loja Dois')).text(),
      await (await patch(a(), s.id, 'Loja Tres')).text(),
    ].join(' ');
    expect(bodies).not.toMatch(/person|Pessoa|userId|householdId/i);
  });
});

describe('schema constraints (trusted SQL)', () => {
  it('rejects a cross-household store_product and price_point', async () => {
    const s = await create(a(), 'Loja Um');
    await expect(
      t.query(
        `insert into store_product (household_id, store_id, item_key, unit, pack_size)
         values ('${hh.ids.h2}', '${s.id}', 'food:leite-meio-gordo', 'ml', 1000)`,
      ),
    ).rejects.toThrow();
    const sp = await seedProduct(s.id, hh.ids.h1);
    await expect(
      t.query(
        `insert into price_point (household_id, store_product_id, price_cents, observed_on, source, confidence)
         values ('${hh.ids.h2}', '${sp}', 99, '${NOW}', 'manual', 'high')`,
      ),
    ).rejects.toThrow();
  });

  it('enforces price_point checks', async () => {
    const s = await create(a(), 'Loja Um');
    const sp = await seedProduct(s.id, hh.ids.h1);
    const ins = (cols: string) =>
      t.query(
        `insert into price_point (household_id, store_product_id, price_cents, observed_on, source, confidence${cols.split('|')[0] ?? ''})
         values ('${hh.ids.h1}', '${sp}', ${cols.split('|')[1] ?? ''})`,
      );
    await expect(ins(`|0, '${NOW}', 'manual', 'high'`)).rejects.toThrow();
    await expect(ins(`|100001, '${NOW}', 'manual', 'high'`)).rejects.toThrow();
    await expect(ins(`|99, '${NOW}', 'other', 'high'`)).rejects.toThrow();
    await expect(ins(`|99, '${NOW}', 'manual', 'certain'`)).rejects.toThrow();
    // Both promo fields or neither, and not before the observation date.
    await expect(
      ins(`, promo_until|99, '${NOW}', 'manual', 'high', '2026-12-10'`),
    ).rejects.toThrow();
    await expect(
      ins(`, promo_until, promo_min_packs|99, '${NOW}', 'manual', 'high', '2026-12-01', 2`),
    ).rejects.toThrow();
    await ins(`, promo_until, promo_min_packs|99, '${NOW}', 'manual', 'high', '2026-12-10', 2`);
  });

  it('enforces store_product checks and variant uniqueness', async () => {
    const s = await create(a(), 'Loja Um');
    await seedProduct(s.id, hh.ids.h1);
    await expect(seedProduct(s.id, hh.ids.h1)).rejects.toThrow();
    const bad = (item: string, unit: string, pack: number) =>
      t.query(
        `insert into store_product (household_id, store_id, item_key, unit, pack_size)
         values ('${hh.ids.h1}', '${s.id}', '${item}', '${unit}', ${String(pack)})`,
      );
    await expect(bad('other:x', 'ml', 1)).rejects.toThrow();
    await expect(bad('food:x', 'kg', 1)).rejects.toThrow();
    await expect(bad('food:x', 'g', 0)).rejects.toThrow();
  });

  it('cascades from the household down to prices', async () => {
    const s = await create(c(), 'Loja C');
    const sp = await seedProduct(s.id, hh.ids.h2);
    await t.query(
      `insert into price_point (household_id, store_product_id, price_cents, observed_on, source, confidence)
       values ('${hh.ids.h2}', '${sp}', 99, '${NOW}', 'manual', 'high')`,
    );
    await t.query(`delete from store where id = '${s.id}'`);
    for (const table of ['store_product', 'price_point']) {
      const rows = await t.query<{ n: string }>(`select count(*) as n from ${table}`);
      expect(Number(rows[0]?.n), table).toBe(0);
    }
  });
});
