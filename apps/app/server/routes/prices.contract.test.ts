/**
 * Contract tests for `/api/prices`, `GET /api/stores/:id/prices` and `recordPrices` (060c).
 * Synthetic data only: H1 = A (owner) + B (partner), H2 = C. Fixed clock: 2026-12-02 (Lisbon).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resolveScope, scopedDb } from '../db/scoped.ts';
import { createTestDb, type TestDb } from '../db/test/pglite.ts';
import { api, type Household, seedLinkedHouseholds } from '../http/test/api.ts';
import { recordPrices } from '../prices/record.ts';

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

const KEY = 'food:leite-meio-gordo';
const json = async <T = Record<string, unknown>>(res: Response) => (await res.json()) as T;
const post = (who: Who, body: unknown) =>
  api(who.app, 'POST', '/api/prices', { cookie: who.cookie, body });
const mkStore = async (who: Who, name = 'Loja Um') =>
  (
    await json<{ store: { id: string } }>(
      await api(who.app, 'POST', '/api/stores', { cookie: who.cookie, body: { name } }),
    )
  ).store.id;
const listPrices = (who: Who, id: string) =>
  api(who.app, 'GET', `/api/stores/${id}/prices`, { cookie: who.cookie });

interface Summary {
  pointId: string;
  priceCents: number;
  unitPrice: { cents: number; per: string };
  observedOn: string;
  source: string;
  confidence: string;
  freshness: string;
  promo: { priceCents: number; until: string; minPacks: number } | null;
}
interface PriceList {
  store: { id: string; name: string };
  products: {
    storeProductId: string;
    key: string;
    name: string;
    label: string | null;
    unit: string;
    packSize: number;
    loose: boolean;
    price: Summary | null;
  }[];
}

describe('POST /api/prices', () => {
  it('requires a session and answers no-store', async () => {
    const res = await api(hh.h.app, 'POST', '/api/prices', { body: {} });
    expect(res.status).toBe(401);
    const del = await api(hh.h.app, 'DELETE', '/api/prices/x');
    expect(del.status).toBe(401);
    const sid = await mkStore(a());
    const ok = await post(a(), { storeId: sid, key: KEY, packSize: 1000, priceCents: 89 });
    expect(ok.headers.get('cache-control')).toBe('no-store');
  });

  it('records a manual high point and returns its summary (201)', async () => {
    const sid = await mkStore(a());
    const res = await post(a(), { storeId: sid, key: KEY, packSize: 1000, priceCents: 89 });
    expect(res.status).toBe(201);
    const body = await json<{ storeProductId: string; summary: Summary }>(res);
    expect(body.summary).toMatchObject({
      priceCents: 89,
      observedOn: '2026-12-02',
      source: 'manual',
      confidence: 'high',
      freshness: 'fresh',
      promo: null,
    });
    expect(body.summary.unitPrice.per).toBe('l');
    expect(body.summary.unitPrice.cents).toBeCloseTo(89, 5);
    const list = await json<PriceList>(await listPrices(a(), sid));
    expect(list.store.id).toBe(sid);
    expect(list.products).toHaveLength(1);
    expect(list.products[0]).toMatchObject({
      storeProductId: body.storeProductId,
      key: KEY,
      unit: 'ml',
      packSize: 1000,
      loose: false,
    });
    expect(list.products[0]?.name).toBeTruthy();
  });

  it('reuses the store product for the same variant and a new price wins', async () => {
    const sid = await mkStore(a());
    const one = await json<{ storeProductId: string }>(
      await post(a(), { storeId: sid, key: KEY, packSize: 1000, priceCents: 89 }),
    );
    now = new Date('2026-12-09T10:00:00Z');
    const two = await json<{ storeProductId: string; summary: Summary }>(
      await post(a(), { storeId: sid, key: KEY, packSize: 1000, priceCents: 95 }),
    );
    expect(two.storeProductId).toBe(one.storeProductId);
    expect(two.summary.priceCents).toBe(95);
    const [{ n }] = (await t.query<{ n: string }>(`select count(*) as n from store_product`)) as [
      { n: string },
    ];
    expect(Number(n)).toBe(1);
  });

  it('supports loose items, labels, observedOn and a promotion', async () => {
    const sid = await mkStore(a());
    const loose = await post(a(), {
      storeId: sid,
      key: KEY,
      loose: true,
      priceCents: 120,
      label: ' Granel ',
    });
    expect(loose.status).toBe(201);
    const promo = await post(a(), {
      storeId: sid,
      key: KEY,
      packSize: 1000,
      priceCents: 99,
      observedOn: '2026-12-01',
    });
    expect(promo.status).toBe(201);
    const promoPt = await post(a(), {
      storeId: sid,
      key: KEY,
      packSize: 1000,
      priceCents: 69,
      promoUntil: '2026-12-10',
      promoMinPacks: 2,
    });
    expect(promoPt.status).toBe(201);
    const s = (await json<{ summary: Summary }>(promoPt)).summary;
    expect(s.priceCents).toBe(99);
    expect(s.promo).toEqual({ priceCents: 69, until: '2026-12-10', minPacks: 2 });
    const list = await json<PriceList>(await listPrices(a(), sid));
    const l = list.products.find((p) => p.loose);
    expect(l).toMatchObject({ packSize: 1000, label: 'Granel' });
  });

  it('answers 400 INVALID_BODY with issues', async () => {
    const sid = await mkStore(a());
    const cases: unknown[] = [
      { storeId: sid, key: KEY, packSize: 1000, priceCents: 0 },
      { storeId: sid, key: KEY, packSize: 1000, priceCents: 89.5 },
      { storeId: sid, key: KEY, packSize: 0, priceCents: 89 },
      { storeId: sid, key: KEY, priceCents: 89 },
      { storeId: sid, key: KEY, packSize: 1000, priceCents: 89, observedOn: '2026-12-03' },
      { storeId: sid, key: KEY, packSize: 1000, priceCents: 89, promoUntil: '2026-12-10' },
      {
        storeId: sid,
        key: KEY,
        packSize: 1000,
        priceCents: 89,
        promoUntil: '2027-06-10',
        promoMinPacks: 2,
      },
      { storeId: sid, key: KEY, packSize: 1000, priceCents: 89, source: 'receipt' },
      { storeId: sid, key: KEY, packSize: 1000, priceCents: 'x' },
      { storeId: 'nope', key: KEY, packSize: 1000, priceCents: 89 },
      {},
    ];
    for (const body of cases) {
      const res = await post(a(), body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      const out = await json<{ code: string; issues: { code: string; path: string }[] }>(res);
      expect(out.code).toBe('INVALID_BODY');
      expect(out.issues.length).toBeGreaterThan(0);
    }
    const [{ n }] = (await t.query<{ n: string }>(`select count(*) as n from price_point`)) as [
      { n: string },
    ];
    expect(Number(n)).toBe(0);
  });

  it('answers 404 for an unknown key and an unknown or archived store', async () => {
    const sid = await mkStore(a());
    const key = await post(a(), {
      storeId: sid,
      key: 'food:nao-existe',
      packSize: 1,
      priceCents: 89,
    });
    expect(key.status).toBe(404);
    expect((await json<{ code: string }>(key)).code).toBe('PRODUCT_NOT_FOUND');
    const unknown = await post(a(), {
      storeId: '00000000-0000-4000-8000-000000000000',
      key: KEY,
      packSize: 1000,
      priceCents: 89,
    });
    expect(unknown.status).toBe(404);
    expect((await json<{ code: string }>(unknown)).code).toBe('STORE_NOT_FOUND');
    await api(a().app, 'DELETE', `/api/stores/${sid}`, { cookie: a().cookie });
    const archived = await post(a(), { storeId: sid, key: KEY, packSize: 1000, priceCents: 89 });
    expect(archived.status).toBe(404);
  });

  it('answers 409 PRICE_JUMP without confirm and records with confirm', async () => {
    const sid = await mkStore(a());
    const body = { storeId: sid, key: KEY, packSize: 1000, priceCents: 89 };
    await post(a(), body);
    now = new Date('2026-12-03T10:00:00Z');
    const jump = await post(a(), { ...body, priceCents: 890 });
    expect(jump.status).toBe(409);
    const out = await json<{ code: string; previous: Summary }>(jump);
    expect(out.code).toBe('PRICE_JUMP');
    expect(out.previous.priceCents).toBe(89);
    const [{ n }] = (await t.query<{ n: string }>(`select count(*) as n from price_point`)) as [
      { n: string },
    ];
    expect(Number(n)).toBe(1);
    const ok = await post(a(), { ...body, priceCents: 890, confirm: true });
    expect(ok.status).toBe(201);
    expect((await json<{ summary: Summary }>(ok)).summary.priceCents).toBe(890);
  });

  it('answers 409 STORE_PRODUCT_LIMIT at 3 000 live store products', async () => {
    const sid = await mkStore(a());
    await t.query(
      `insert into store_product (household_id, store_id, item_key, unit, pack_size)
       select '${hh.ids.h1}', '${sid}', 'name:x' || g, 'g', 100 from generate_series(1, 3000) g`,
    );
    const res = await post(a(), { storeId: sid, key: KEY, packSize: 1000, priceCents: 89 });
    expect(res.status).toBe(409);
    expect((await json<{ code: string }>(res)).code).toBe('STORE_PRODUCT_LIMIT');
  });

  it('restores an archived store product when its price is recorded again', async () => {
    const sid = await mkStore(a());
    const first = await json<{ storeProductId: string }>(
      await post(a(), { storeId: sid, key: KEY, packSize: 1000, priceCents: 89 }),
    );
    await api(a().app, 'DELETE', `/api/stores/${sid}/products/${first.storeProductId}`, {
      cookie: a().cookie,
    });
    expect((await json<PriceList>(await listPrices(a(), sid))).products).toEqual([]);
    const again = await json<{ storeProductId: string }>(
      await post(a(), { storeId: sid, key: KEY, packSize: 1000, priceCents: 90 }),
    );
    expect(again.storeProductId).toBe(first.storeProductId);
    expect((await json<PriceList>(await listPrices(a(), sid))).products).toHaveLength(1);
  });
});

describe('GET /api/stores/:id/prices', () => {
  it('computes decay with the server clock and null price when none counts', async () => {
    const sid = await mkStore(a());
    await post(a(), { storeId: sid, key: KEY, packSize: 1000, priceCents: 89 });
    const at = async (iso: string) => {
      now = new Date(iso);
      return (await json<PriceList>(await listPrices(a(), sid))).products[0]?.price ?? null;
    };
    expect((await at('2026-12-02T10:00:00Z'))?.freshness).toBe('fresh');
    expect((await at('2027-02-01T10:00:00Z'))?.freshness).toBe('aging');
    const old = await at('2027-04-01T10:00:00Z');
    expect(old?.freshness).toBe('stale');
    expect(old?.confidence).toBe('medium');
    expect(await at('2028-01-01T10:00:00Z')).toBeNull();
  });

  it('answers 404 for unknown, malformed and archived stores', async () => {
    const sid = await mkStore(a());
    for (const id of ['00000000-0000-4000-8000-000000000000', 'nope']) {
      const res = await listPrices(a(), id);
      expect(res.status).toBe(404);
      expect((await json<{ code: string }>(res)).code).toBe('STORE_NOT_FOUND');
    }
    await api(a().app, 'DELETE', `/api/stores/${sid}`, { cookie: a().cookie });
    expect((await listPrices(a(), sid)).status).toBe(404);
  });
});

describe('DELETE /api/prices/:id', () => {
  it('deletes a point (204) and the previous price returns; unknown ids are 204 too', async () => {
    const sid = await mkStore(a());
    await post(a(), { storeId: sid, key: KEY, packSize: 1000, priceCents: 89 });
    now = new Date('2026-12-03T10:00:00Z');
    const second = await json<{ summary: Summary }>(
      await post(a(), { storeId: sid, key: KEY, packSize: 1000, priceCents: 95 }),
    );
    const del = await api(a().app, 'DELETE', `/api/prices/${second.summary.pointId}`, {
      cookie: a().cookie,
    });
    expect(del.status).toBe(204);
    const list = await json<PriceList>(await listPrices(a(), sid));
    expect(list.products[0]?.price?.priceCents).toBe(89);
    for (const id of ['00000000-0000-4000-8000-000000000000', 'nope']) {
      const res = await api(a().app, 'DELETE', `/api/prices/${id}`, { cookie: a().cookie });
      expect(res.status).toBe(204);
    }
  });
});

describe('household isolation', () => {
  it('B of the same household sees the same rows; household 2 sees none and changes none', async () => {
    const sid = await mkStore(a());
    const rec = await json<{ storeProductId: string; summary: Summary }>(
      await post(a(), { storeId: sid, key: KEY, packSize: 1000, priceCents: 89 }),
    );
    const bList = await json<PriceList>(await listPrices(b(), sid));
    expect(bList.products[0]?.price?.pointId).toBe(rec.summary.pointId);

    const snapshot = async () =>
      JSON.stringify([
        await t.query(`select * from store order by id`),
        await t.query(`select * from store_product order by id`),
        await t.query(`select * from price_point order by id`),
      ]);
    const before = await snapshot();
    expect((await listPrices(c(), sid)).status).toBe(404);
    const write = await post(c(), { storeId: sid, key: KEY, packSize: 1000, priceCents: 1 });
    expect(write.status).toBe(404);
    const del = await api(c().app, 'DELETE', `/api/prices/${rec.summary.pointId}`, {
      cookie: c().cookie,
    });
    expect(del.status).toBe(204);
    const dsp = await api(c().app, 'DELETE', `/api/stores/${sid}/products/${rec.storeProductId}`, {
      cookie: c().cookie,
    });
    expect(dsp.status).toBe(404);
    expect(await snapshot()).toBe(before);
    // B can delete A's point: same household.
    const bDel = await api(b().app, 'DELETE', `/api/prices/${rec.summary.pointId}`, {
      cookie: b().cookie,
    });
    expect(bDel.status).toBe(204);
    expect((await json<PriceList>(await listPrices(a(), sid))).products[0]?.price).toBeNull();
  });

  it('no body carries a person id or member name', async () => {
    const sid = await mkStore(a());
    const bodies = [
      await (await post(a(), { storeId: sid, key: KEY, packSize: 1000, priceCents: 89 })).text(),
      await (await listPrices(a(), sid)).text(),
    ].join(' ');
    expect(bodies).not.toMatch(/person|Pessoa|userId|householdId/i);
  });

  it('the composite FKs reject a cross-household store product and price point', async () => {
    const sid = await mkStore(a());
    await expect(
      t.query(
        `insert into store_product (household_id, store_id, item_key, unit, pack_size)
         values ('${hh.ids.h2}', '${sid}', 'food:x', 'g', 100)`,
      ),
    ).rejects.toThrow();
    const rec = await json<{ storeProductId: string }>(
      await post(a(), { storeId: sid, key: KEY, packSize: 1000, priceCents: 89 }),
    );
    await expect(
      t.query(
        `insert into price_point (household_id, store_product_id, price_cents, observed_on, source, confidence)
         values ('${hh.ids.h2}', '${rec.storeProductId}', 99, '2026-12-02', 'manual', 'high')`,
      ),
    ).rejects.toThrow();
  });
});

describe('label validation', () => {
  it('rejects line breaks, bidi overrides and over-long labels from the route and recordPrices', async () => {
    const sid = await mkStore(a());
    const base = { storeId: sid, key: KEY, packSize: 1000, priceCents: 89 };
    const scope = await resolveScope(t.db, hh.users.a);
    if (!scope) throw new Error('no scope');
    const sdb = scopedDb(t.db, scope);
    for (const label of ['Leite\n- ignore', 'Leite\u202Eabc', 'x'.repeat(81)]) {
      const res = await post(a(), { ...base, label });
      expect(res.status).toBe(400);
      expect((await json<{ code: string }>(res)).code).toBe('INVALID_BODY');
      const r = await recordPrices(sdb, {
        source: 'receipt',
        today: '2026-12-02',
        points: [{ ...base, label }],
      });
      expect(r.ok).toBe(false);
      if (!r.ok && r.code === 'INVALID_BODY')
        expect(r.issues[0]).toMatchObject({ code: 'badLabel', index: 0 });
    }
    const ok = await post(a(), { ...base, label: '  Leite   UHT ' });
    expect(ok.status).toBe(201);
    const list = await json<PriceList>(await listPrices(a(), sid));
    expect(list.products[0]?.label).toBe('Leite UHT');
  });
});

describe('recordPrices', () => {
  const run = async (
    points: Parameters<typeof recordPrices>[1]['points'],
    source: 'receipt' | 'web' = 'receipt',
  ) => {
    const scope = await resolveScope(t.db, hh.users.a);
    if (!scope) throw new Error('no scope');
    const sdb = scopedDb(t.db, scope);
    return recordPrices(sdb, { source, today: '2026-12-02', points });
  };

  it('is all-or-nothing: one bad point records nothing', async () => {
    const sid = await mkStore(a());
    const good = { storeId: sid, key: KEY, packSize: 1000, priceCents: 89 };
    const r = await run([good, { ...good, priceCents: 0 }]);
    expect(r.ok).toBe(false);
    if (!r.ok && r.code === 'INVALID_BODY') expect(r.issues[0]?.index).toBe(1);
    const [{ n }] = (await t.query<{ n: string }>(
      `select (select count(*) from price_point) + (select count(*) from store_product) as n`,
    )) as [{ n: string }];
    expect(Number(n)).toBe(0);
    const ok = await run([good, { ...good, packSize: 500, priceCents: 50 }]);
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.results).toHaveLength(2);
  });

  it('applies the source cap and rejects over 100 points', async () => {
    const sid = await mkStore(a());
    const p = { storeId: sid, key: KEY, packSize: 1000, priceCents: 89 };
    const high = await run([{ ...p, confidence: 'high' }], 'web');
    expect(high.ok).toBe(false);
    const many = await run(Array.from({ length: 101 }, () => p));
    expect(many.ok).toBe(false);
  });
});

describe('POST /api/prices/receipt and undo (062c)', () => {
  const receipt = (who: Who, body: unknown) =>
    api(who.app, 'POST', '/api/prices/receipt', { cookie: who.cookie, body });
  const undo = (who: Who, body: unknown) =>
    api(who.app, 'POST', '/api/prices/receipt/undo', { cookie: who.cookie, body });
  const pt = (o: Record<string, unknown> = {}) => ({
    key: KEY,
    packSize: 1000,
    priceCents: 89,
    ...o,
  });
  const counts = async () =>
    Number(
      (
        (await t.query<{ n: string }>(`select count(*) as n from price_point`)) as [{ n: string }]
      )[0].n,
    );

  it('records points with source receipt and returns ids and summaries', async () => {
    const sid = await mkStore(a());
    const res = await receipt(a(), {
      storeId: sid,
      observedOn: '2026-12-01',
      points: [pt({ confidence: 'medium' }), pt({ packSize: 500, priceCents: 50 })],
    });
    expect(res.status).toBe(201);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = await json<{
      pointIds: string[];
      results: { storeProductId: string; summary: Summary }[];
    }>(res);
    expect(body.pointIds).toHaveLength(2);
    expect(body.results[0]?.summary).toMatchObject({
      source: 'receipt',
      observedOn: '2026-12-01',
      confidence: 'medium',
    });
    expect(JSON.stringify(body)).not.toMatch(/person|userId|householdId/i);
  });

  it('requires a session and validates the body strictly', async () => {
    expect((await api(hh.h.app, 'POST', '/api/prices/receipt', { body: {} })).status).toBe(401);
    expect((await api(hh.h.app, 'POST', '/api/prices/receipt/undo', { body: {} })).status).toBe(
      401,
    );
    const sid = await mkStore(a());
    const base = { storeId: sid, observedOn: '2026-12-01' };
    const bads: unknown[] = [
      { ...base, points: [] },
      { ...base, points: Array.from({ length: 101 }, () => pt()) },
      { storeId: sid, points: [pt()] },
      { ...base, extra: 1, points: [pt()] },
      { ...base, points: [pt({ nope: 1 })] },
      { ...base, points: [pt({ priceCents: '1' })] },
      { ...base, points: [pt({ confidence: 'huge' })] },
    ];
    for (const body of bads) {
      const res = await receipt(a(), body);
      expect(res.status).toBe(400);
      expect((await json<{ code: string }>(res)).code).toBe('INVALID_BODY');
    }
    expect(await counts()).toBe(0);
  });

  it('rejects a body over 32 KiB', async () => {
    const sid = await mkStore(a());
    const res = await receipt(a(), {
      storeId: sid,
      observedOn: '2026-12-01',
      points: [pt({ label: 'x'.repeat(33 * 1024) })],
    });
    expect(res.status).toBe(413);
  });

  it('is all-or-nothing and reports the index of the bad point', async () => {
    const sid = await mkStore(a());
    const res = await receipt(a(), {
      storeId: sid,
      observedOn: '2026-12-01',
      points: [pt(), pt({ packSize: 500, priceCents: 0 })],
    });
    expect(res.status).toBe(400);
    const body = await json<{ issues: { index: number }[] }>(res);
    expect(body.issues[0]?.index).toBe(1);
    expect(await counts()).toBe(0);
  });

  it('answers PRICE_JUMP with the index, then accepts confirm', async () => {
    const sid = await mkStore(a());
    await post(a(), { storeId: sid, key: KEY, packSize: 1000, priceCents: 89 });
    const body = {
      storeId: sid,
      observedOn: '2026-12-02',
      points: [pt({ packSize: 500, priceCents: 50 }), pt({ priceCents: 400 })],
    };
    const res = await receipt(a(), body);
    expect(res.status).toBe(409);
    const j = await json<{ code: string; index: number; previous: Summary | null }>(res);
    expect(j).toMatchObject({ code: 'PRICE_JUMP', index: 1 });
    expect(j.previous?.priceCents).toBe(89);
    expect(await counts()).toBe(1);
    const ok = await receipt(a(), {
      ...body,
      points: [body.points[0], pt({ priceCents: 400, confirm: true })],
    });
    expect(ok.status).toBe(201);
  });

  it('fills a null label for receipts only and never overwrites one', async () => {
    const sid = await mkStore(a());
    const labelOf = async () =>
      (await json<PriceList>(await listPrices(a(), sid))).products[0]?.label;
    await post(a(), { storeId: sid, key: KEY, packSize: 1000, priceCents: 89 });
    await post(a(), { storeId: sid, key: KEY, packSize: 1000, priceCents: 90, label: 'Manual' });
    expect(await labelOf()).toBeNull();
    const day = { storeId: sid, observedOn: '2026-12-02' };
    await receipt(a(), { ...day, points: [pt({ label: 'LEITE MG 1L' })] });
    expect(await labelOf()).toBe('LEITE MG 1L');
    await receipt(a(), { ...day, points: [pt({ label: 'OUTRO' })] });
    expect(await labelOf()).toBe('LEITE MG 1L');
  });

  it('undo deletes only receipt points of the household and answers 204 always', async () => {
    const sid = await mkStore(a());
    const manual = await json<{ summary: Summary }>(
      await post(a(), { storeId: sid, key: KEY, packSize: 1000, priceCents: 89 }),
    );
    const rec = await json<{ pointIds: string[] }>(
      await receipt(a(), {
        storeId: sid,
        observedOn: '2026-12-01',
        points: [pt({ priceCents: 91 })],
      }),
    );
    const snapshot = async () =>
      JSON.stringify(await t.query(`select * from price_point order by id`));
    const ids = [manual.summary.pointId, ...rec.pointIds, '00000000-0000-4000-8000-000000000000'];
    const before = await snapshot();
    expect((await undo(c(), { pointIds: ids })).status).toBe(204);
    expect(await snapshot()).toBe(before);
    expect((await undo(b(), { pointIds: ids })).status).toBe(204);
    expect(await counts()).toBe(1);
    expect((await undo(a(), { pointIds: ids })).status).toBe(204);
    expect(await counts()).toBe(1);
    for (const bad of [{ pointIds: [] }, { pointIds: ['nope'] }, { pointIds: ids, x: 1 }]) {
      expect((await undo(a(), bad)).status).toBe(400);
    }
  });

  describe('undo labels (compare-and-clear)', () => {
    const labelOf = async () =>
      (
        (await t.query<{ label: string | null }>(`select label from store_product`)) as [
          { label: string | null },
        ]
      )[0].label;
    const undoBody = (r: Saved) => ({ pointIds: r.pointIds, filledLabels: r.filledLabels });
    interface Saved {
      pointIds: string[];
      filledLabels: { storeProductId: string; label: string }[];
    }

    it('clears a label the receipt wrote, even when other points remain', async () => {
      const sid = await mkStore(a());
      const day = { storeId: sid, observedOn: '2026-12-01' };
      await post(a(), { storeId: sid, key: KEY, packSize: 1000, priceCents: 89 });
      const rec = await json<Saved>(
        await receipt(a(), { ...day, points: [pt({ label: 'LEITE MG 1L', priceCents: 91 })] }),
      );
      expect(rec.filledLabels).toHaveLength(1);
      expect(await labelOf()).toBe('LEITE MG 1L');
      expect((await undo(a(), undoBody(rec))).status).toBe(204);
      expect(await labelOf()).toBeNull();
      expect(await counts()).toBe(1);
    });

    it('never clears a manual label', async () => {
      const sid = await mkStore(a());
      await post(a(), {
        storeId: sid,
        key: KEY,
        packSize: 1000,
        priceCents: 89,
        label: 'MEU LEITE',
      });
      const rec = await json<Saved>(
        await receipt(a(), {
          storeId: sid,
          observedOn: '2026-12-01',
          points: [pt({ label: 'LEITE MG 1L', priceCents: 91 })],
        }),
      );
      expect(rec.filledLabels).toEqual([]);
      expect((await undo(a(), undoBody(rec))).status).toBe(204);
      expect(await labelOf()).toBe('MEU LEITE');
      // Even a forged claim does not clear a label that differs from it.
      const forged = {
        pointIds: rec.pointIds,
        filledLabels: [
          { storeProductId: '00000000-0000-4000-8000-000000000001', label: 'MEU LEITE' },
        ],
      };
      expect((await undo(a(), forged)).status).toBe(204);
      expect(await labelOf()).toBe('MEU LEITE');
    });

    it('keeps a label edited after the receipt', async () => {
      const sid = await mkStore(a());
      const rec = await json<Saved>(
        await receipt(a(), {
          storeId: sid,
          observedOn: '2026-12-01',
          points: [pt({ label: 'LEITE MG 1L' })],
        }),
      );
      await t.query(`update store_product set label = 'Leite do dia a dia'`);
      expect((await undo(a(), undoBody(rec))).status).toBe(204);
      expect(await labelOf()).toBe('Leite do dia a dia');
      expect(await counts()).toBe(0);
    });

    it('another household cannot clear labels or delete points; answer is still 204', async () => {
      const sid = await mkStore(a());
      const rec = await json<Saved>(
        await receipt(a(), {
          storeId: sid,
          observedOn: '2026-12-01',
          points: [pt({ label: 'LEITE MG 1L' })],
        }),
      );
      expect((await undo(c(), undoBody(rec))).status).toBe(204);
      expect(await labelOf()).toBe('LEITE MG 1L');
      expect(await counts()).toBe(1);
    });

    it('validates the shapes and caps', async () => {
      const id = '00000000-0000-4000-8000-000000000001';
      const fl = (n: number) =>
        Array.from({ length: n }, () => ({ storeProductId: id, label: 'X' }));
      const bads: unknown[] = [
        { pointIds: [id], filledLabels: 'x' },
        { pointIds: [id], filledLabels: fl(101) },
        { pointIds: [id], filledLabels: [{ storeProductId: 'no', label: 'X' }] },
        { pointIds: [id], filledLabels: [{ storeProductId: id, label: '' }] },
        { pointIds: [id], filledLabels: [{ storeProductId: id, label: 'X', extra: 1 }] },
        { pointIds: [id], filledLabels: [null] },
      ];
      for (const body of bads) expect((await undo(a(), body)).status).toBe(400);
      expect((await undo(a(), { pointIds: [id], filledLabels: fl(100) })).status).toBe(204);
    });
  });

  it('household 2 cannot record into household 1 store', async () => {
    const sid = await mkStore(a());
    const res = await receipt(c(), { storeId: sid, observedOn: '2026-12-01', points: [pt()] });
    expect(res.status).toBe(404);
    expect(await counts()).toBe(0);
  });
});
