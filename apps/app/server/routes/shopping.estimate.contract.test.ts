/**
 * Contract tests for `GET /api/shopping/estimate` and the `setMainStore` write check (spec 064b).
 * Synthetic data only: H1 = A (owner) + B (partner), H2 = C. Fixed clock: Wednesday 2026-12-02
 * (Lisbon), whose week starts on Monday 2026-11-30.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb, type TestDb } from '../db/test/pglite.ts';
import { api, type Household, seedLinkedHouseholds } from '../http/test/api.ts';

const now = new Date('2026-12-02T10:00:00Z');
let t: TestDb;
let hh: Household;

const THIS = '2026-11-30';
const NEXT = '2026-12-07';
const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const RICE = 'food:arroz-cru';
const MILK = 'food:leite-meio-gordo';

beforeEach(async () => {
  t = await createTestDb();
  hh = await seedLinkedHouseholds(t.db, { app: { clock: () => now } });
}, 120_000);
afterEach(async () => {
  vi.restoreAllMocks();
  await t.close();
});

const a = () => ({ app: hh.h.app, cookie: hh.cookies.a });
const b = () => ({ app: hh.h.app, cookie: hh.cookies.b });
const c = () => ({ app: hh.hc.app, cookie: hh.cookies.c });
type Who = ReturnType<typeof a>;

const json = async <T = Record<string, unknown>>(res: Response) => (await res.json()) as T;
const estimate = (who: Who, start: string = THIS) =>
  api(who.app, 'GET', `/api/shopping/estimate?start=${start}`, { cookie: who.cookie });
const mkStore = async (who: Who, name: string) =>
  (
    await json<{ store: { id: string } }>(
      await api(who.app, 'POST', '/api/stores', { cookie: who.cookie, body: { name } }),
    )
  ).store.id;
const price = (who: Who, storeId: string, key: string, priceCents: number) =>
  api(who.app, 'POST', '/api/prices', {
    cookie: who.cookie,
    body: { storeId, key, packSize: 1000, priceCents },
  });
const add = (who: Who, n: number, key: string) =>
  api(who.app, 'POST', '/api/shopping/ops', {
    cookie: who.cookie,
    body: { ops: [{ op: 'add', id: ID(n), key, at: now.getTime() }] },
  });
const ctxOps = (who: Who, ops: unknown[]) =>
  api(who.app, 'POST', '/api/household/context/ops', { cookie: who.cookie, body: { ops } });

interface Body {
  start: string;
  lines: number;
  settings: { budgetCents: number | null; mainStoreId: string | null };
  stores: {
    id: string;
    name: string;
    low: number;
    mid: number;
    high: number;
    eligible: boolean;
    priced: number;
    missing: number;
  }[];
  verdict: { kind: string; storeId?: string; reason?: string };
  split: {
    primary: string;
    secondary: string;
    moved: string[];
    fills: string[];
    saving: { low: number; mid: number; high: number };
  } | null;
  reference: { storeId: string; low: number; mid: number; high: number } | null;
  missing: string[];
  budget: { status: string; over: unknown } | null;
  names: Record<string, string>;
}

async function seedTwoStores(who: Who, cents = [800, 200, 300, 200]) {
  const one = await mkStore(who, 'Loja Um');
  const two = await mkStore(who, 'Loja Dois');
  const [l] = await t.query<{ id: string }>(
    `insert into shopping_list (household_id, start, rev, generated_at)
     values ('${hh.ids.h1}', '${THIS}', 1, '2026-12-01T08:00:00Z') returning id`,
  );
  for (const [n, key, name, aisle, unit] of [
    [1, RICE, 'Arroz', 'dryGoods', 'g'],
    [2, MILK, 'Leite', 'dairy', 'ml'],
  ] as const)
    await t.query(
      `insert into shopping_item (id, household_id, list_id, item_key, name, aisle, unit, qty, packs, from_meal, uses)
       values ('${ID(n)}', '${hh.ids.h1}', '${l?.id ?? ''}', '${key}', '${name}', '${aisle}', '${unit}', 1000, '[]'::jsonb, true, '{}')`,
    );
  await price(who, one, RICE, cents[0] ?? 0);
  await price(who, one, MILK, cents[1] ?? 0);
  await price(who, two, RICE, cents[2] ?? 0);
  await price(who, two, MILK, cents[3] ?? 0);
  return { one, two };
}

describe('GET /api/shopping/estimate', () => {
  it('needs a session and answers no-store', async () => {
    const res = await api(hh.h.app, 'GET', `/api/shopping/estimate?start=${THIS}`);
    expect(res.status).toBe(401);
    expect((await estimate(a())).headers.get('cache-control')).toBe('no-store');
  });

  it('accepts this and next Monday only', async () => {
    expect((await estimate(a(), THIS)).status).toBe(200);
    expect((await estimate(a(), NEXT)).status).toBe(200);
    for (const start of ['2026-11-23', '2026-12-14', '2026-12-01', 'x', '']) {
      const res = await estimate(a(), start);
      expect(res.status, start).toBe(400);
      expect(await json(res)).toEqual({ code: 'WEEK_OUT_OF_RANGE' });
    }
    const none = await api(hh.h.app, 'GET', '/api/shopping/estimate', { cookie: hh.cookies.a });
    expect(none.status).toBe(400);
  });

  it('answers an empty basket with zeros and an unknown verdict', async () => {
    await mkStore(a(), 'Loja Um');
    const body = await json<Body>(await estimate(a()));
    expect(body.lines).toBe(0);
    expect(body.settings).toEqual({ budgetCents: null, mainStoreId: null });
    expect(body.stores).toHaveLength(1);
    expect(body.stores[0]).toMatchObject({ name: 'Loja Um', low: 0, mid: 0, high: 0 });
    expect(body.verdict).toEqual({ kind: 'unknown', reason: 'noPrices' });
    expect(body.split).toBeNull();
    expect(body.reference).toBeNull();
    expect(body.budget).toBeNull();
    expect(body.names).toEqual({});
  });

  it('compares two stores with integer cents and a verdict', async () => {
    const { one, two } = await seedTwoStores(a());
    const body = await json<Body>(await estimate(a()));
    expect(body.lines).toBe(2);
    expect(body.stores.map((s) => s.id).sort()).toEqual([one, two].sort());
    for (const s of body.stores) {
      for (const k of ['low', 'mid', 'high'] as const) expect(Number.isInteger(s[k])).toBe(true);
      expect(s.low).toBeLessThanOrEqual(s.mid);
      expect(s.mid).toBeLessThanOrEqual(s.high);
      expect(s.priced).toBe(2);
    }
    expect(body.verdict).toMatchObject({ kind: 'cheapest', storeId: two });
    expect(body.reference?.storeId).toBe(two);
    expect(body.missing).toEqual([]);
  });

  it('suggests a split when each store is cheaper for one item', async () => {
    const { one, two } = await seedTwoStores(a(), [1000, 200, 300, 900]);
    const body = await json<Body>(await estimate(a()));
    expect(body.split).not.toBeNull();
    expect([body.split?.primary, body.split?.secondary].sort()).toEqual([one, two].sort());
    expect(body.split?.moved).toHaveLength(1);
    const names = Object.keys(body.names);
    expect(names).toEqual(expect.arrayContaining([one, two]));
  });

  it('reports a line without price and names it', async () => {
    const one = await mkStore(a(), 'Loja Um');
    await add(a(), 1, RICE);
    await add(a(), 2, MILK);
    await price(a(), one, RICE, 300);
    const body = await json<Body>(await estimate(a()));
    expect(body.missing).toEqual([ID(2)]);
    expect(Object.keys(body.names)).toEqual([ID(2)]);
  });

  it('ignores an archived store and returns the main store only while live', async () => {
    const { one, two } = await seedTwoStores(a());
    expect((await ctxOps(a(), [{ op: 'setMainStore', storeId: one }])).status).toBe(200);
    let body = await json<Body>(await estimate(a()));
    expect(body.settings.mainStoreId).toBe(one);
    expect(body.stores[0]?.id).toBe(one);
    expect(
      (await api(a().app, 'DELETE', `/api/stores/${one}`, { cookie: a().cookie })).status,
    ).toBe(204);
    body = await json<Body>(await estimate(a()));
    expect(body.settings.mainStoreId).toBeNull();
    expect(body.stores.map((s) => s.id)).toEqual([two]);
  });

  it('ignores an archived store product: the line goes missing', async () => {
    const one = await mkStore(a(), 'Loja Um');
    await add(a(), 1, RICE);
    await price(a(), one, RICE, 300);
    expect((await json<Body>(await estimate(a()))).stores[0]?.priced).toBe(1);
    await t.query(`update store_product set archived_at = now()`);
    const body = await json<Body>(await estimate(a()));
    expect(body.stores[0]?.priced).toBe(0);
    expect(body.missing).toEqual([ID(1)]);
    expect(body.verdict).toEqual({ kind: 'unknown', reason: 'noPrices' });
  });

  it('rounds money outward: low floor, mid round, high ceil', async () => {
    const one = await mkStore(a(), 'Loja Um');
    await add(a(), 1, RICE);
    await price(a(), one, RICE, 335);
    const s = (await json<Body>(await estimate(a()))).stores[0];
    // The raw spread is about 335 * 0.97 = 324.95 and 335 * 1.03 = 345.05.
    expect([s?.low, s?.mid, s?.high]).toEqual([324, 335, 346]);
  });

  it('ignores price points older than a year', async () => {
    const one = await mkStore(a(), 'Loja Um');
    await add(a(), 1, RICE);
    await price(a(), one, RICE, 300);
    await t.query(`update price_point set observed_on = '2025-01-01'`);
    const body = await json<Body>(await estimate(a()));
    expect(body.stores[0]?.priced).toBe(0);
  });

  it('still answers, with null settings, when the stored context fails to load', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await mkStore(a(), 'Loja Um');
    await t.query(
      `insert into household_context (household_id, doc, rev) values ('${hh.ids.h1}', '{"junk":1}', 1)`,
    );
    const res = await estimate(a());
    expect(res.status).toBe(200);
    const body = await json<Body>(res);
    expect(body.settings).toEqual({ budgetCents: null, mainStoreId: null });
    expect(body.budget).toBeNull();
    expect(err).toHaveBeenCalled();
    for (const call of err.mock.calls) expect(String(call[0])).toMatch(/^context_doc_invalid/);
  });

  it('computes the budget status against the reference', async () => {
    await seedTwoStores(a());
    expect((await ctxOps(a(), [{ op: 'setBudget', cents: 1000 }])).status).toBe(200);
    const body = await json<Body>(await estimate(a()));
    expect(body.settings.budgetCents).toBe(1000);
    expect(body.budget?.status).toBe('within');
    await ctxOps(a(), [{ op: 'setBudget', cents: 1500 }]);
    await t.query(`update price_point set price_cents = price_cents * 10`);
    const over = await json<Body>(await estimate(a()));
    expect(over.budget?.status).toBe('over');
  });

  it('gives both members of a household byte-identical bodies', async () => {
    await seedTwoStores(a());
    await ctxOps(a(), [{ op: 'setBudget', cents: 1500 }]);
    expect(await (await estimate(a())).text()).toBe(await (await estimate(b())).text());
  });

  it('keeps household B independent of household A and free of person or recipe fields', async () => {
    const before = await (await estimate(c())).text();
    await seedTwoStores(a(), [1000, 200, 300, 900]);
    await ctxOps(a(), [{ op: 'setBudget', cents: 1500 }]);
    expect(await (await estimate(c())).text()).toBe(before);
    await add(a(), 3, 'food:ovo');
    const body = await json<Body>(await estimate(a()));
    const exact = (v: unknown, keys: string[], at: string) => {
      expect(Object.keys(v as object).sort(), at).toEqual([...keys].sort());
    };
    const money = ['low', 'mid', 'high'];
    exact(
      body,
      [
        'start',
        'lines',
        'settings',
        'stores',
        'verdict',
        'split',
        'reference',
        'missing',
        'budget',
        'names',
      ],
      'top',
    );
    exact(body.settings, ['budgetCents', 'mainStoreId'], 'settings');
    expect(body.stores.length).toBeGreaterThan(0);
    for (const s of body.stores)
      exact(
        s,
        [
          ...money,
          'id',
          'name',
          'coverage',
          'eligible',
          'confidence',
          'priced',
          'missing',
          'assumed',
          'promoLines',
        ],
        'store',
      );
    if (body.verdict.kind === 'cheapest')
      exact(body.verdict, ['kind', 'storeId', 'saving'], 'verdict');
    else if (body.verdict.kind === 'similar') exact(body.verdict, ['kind', 'storeIds'], 'verdict');
    else exact(body.verdict, ['kind', 'reason'], 'verdict');
    expect(body.split).not.toBeNull();
    exact(body.split, ['primary', 'secondary', 'moved', 'fills', 'saving'], 'split');
    exact(body.split?.saving, money, 'split.saving');
    expect(body.reference).not.toBeNull();
    exact(body.reference, [...money, 'storeId', 'missing'], 'reference');
    expect(body.budget).not.toBeNull();
    exact(body.budget, ['status', 'over'], 'budget');
    const allowed = new Set(['Loja Um', 'Loja Dois', 'Arroz', 'Leite', 'Ovo']);
    const lineNames = await t.query<{ name: string }>(
      `select name from shopping_item where household_id = '${hh.ids.h1}'`,
    );
    for (const n of lineNames) allowed.add(n.name);
    const values = Object.values(body.names);
    expect(values.length).toBeGreaterThan(0);
    for (const v of values) expect(allowed.has(v), v).toBe(true);
    for (const id of Object.keys(body.names))
      expect([
        ...body.stores.map((s) => s.id),
        ...body.missing,
        ...(body.split?.moved ?? []),
        ...(body.split?.fills ?? []),
      ]).toContain(id);
  });
});

describe('POST /api/household/context/ops setMainStore', () => {
  it('accepts a live store of the household', async () => {
    const one = await mkStore(a(), 'Loja Um');
    const res = await ctxOps(a(), [{ op: 'setMainStore', storeId: one }]);
    expect(res.status).toBe(200);
    expect((await ctxOps(b(), [{ op: 'setMainStore', storeId: null }])).status).toBe(200);
  });

  it('refuses another household store or an archived one, without writing', async () => {
    const foreign = await mkStore(c(), 'Loja C');
    const res = await ctxOps(a(), [{ op: 'setMainStore', storeId: foreign }]);
    expect(res.status).toBe(400);
    const body = await json<{ code: string; issues: { code: string }[] }>(res);
    expect(body.code).toBe('CONTEXT_INVALID');
    expect(body.issues.map((i) => i.code)).toContain('unknownStore');

    const mine = await mkStore(a(), 'Loja Um');
    await api(a().app, 'DELETE', `/api/stores/${mine}`, { cookie: a().cookie });
    const archived = await ctxOps(a(), [{ op: 'setMainStore', storeId: mine }]);
    expect(archived.status).toBe(400);

    const rows = await t.query(
      `select 1 from household_context where household_id = '${hh.ids.h1}'`,
    );
    expect(rows).toHaveLength(0);
  });
});
