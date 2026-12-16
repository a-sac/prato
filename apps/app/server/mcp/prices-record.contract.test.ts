/**
 * Spec 063c contract and privacy: the `prices` MCP tool, action `record`, through the
 * real `/mcp` route with tokens from the scripted OAuth flow. H1 = A + B, H2 = C, each seeded from
 * the same synthetic generator with distinct marker names. Fixed clock: Wednesday 2026-12-02.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createTestDb, type TestDb } from '../db/test/pglite.ts';
import { estimateTokens } from './__tests__/tokens.ts';
import { connectMcp, seedMcpWorld, type McpWorld } from './test/mcp-client.ts';
import { addItem, mkProduct, mkStore, setPrice, type Who } from './test/prices-seed.ts';

let t: TestDb;
let w: McpWorld;
const now = new Date('2026-12-02T10:00:00Z');
const RICE = 'food:arroz-cru';
const MILK = 'food:leite-meio-gordo';

beforeEach(() => {
  return () => {
    vi.restoreAllMocks();
  };
});

type Marker = 'H1' | 'H2';
const stores = (m: Marker) => [`Loja ${m} Alfa`, `Loja ${m} Beta`];
const custom = (m: Marker) => `Produto ${m} sintetico`;

/** One synthetic household: rice priced fresh in both stores, milk old at the first, a custom item unpriced. */
async function seed(who: Who, m: Marker): Promise<void> {
  const [alfa, beta] = await Promise.all(stores(m).map((n) => mkStore(who, n)));
  if (!alfa || !beta) throw new Error('store');
  const key = await mkProduct(who, custom(m));
  const base = m === 'H1' ? 10 : 20;
  await addItem(who, base + 1, RICE, now.getTime());
  await addItem(who, base + 2, MILK, now.getTime());
  await addItem(who, base + 3, key, now.getTime());
  await setPrice(who, alfa, RICE, 120, '2026-12-01');
  await setPrice(who, beta, RICE, 100, '2026-12-01');
  await setPrice(who, alfa, MILK, 90, '2026-09-01');
}

beforeAll(async () => {
  t = await createTestDb();
  w = await seedMcpWorld(t.db, { clock: () => now });
  await seed({ app: w.h.app, cookie: w.cookies.a }, 'H1');
  await seed({ app: w.hc.app, cookie: w.cookies.c }, 'H2');
}, 120_000);
afterAll(async () => {
  await t.close();
});

type Wh = 'a' | 'b' | 'c';

describe('prices record', () => {
  type Mcp = Awaited<ReturnType<typeof connectMcp>>;
  const open: Partial<Record<Wh, Mcp>> = {};
  afterAll(async () => {
    for (const c of Object.values(open)) await c.close();
  });
  async function call(who: Wh, args: Record<string, unknown>) {
    const c = (open[who] ??= await connectMcp(who === 'c' ? w.hc.app : w.h.app, w.tokens[who]));
    const res = await c.callTool({ name: 'prices', arguments: args });
    const text = (res.content as { type: string; text?: string }[])
      .map((b) => b.text ?? '')
      .join('');
    let json: Record<string, unknown> = {};
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      // plain-text protocol error
    }
    return { isError: res.isError === true, text, json };
  }
  const rec = (items: unknown[], origin: 'web' | 'user' = 'web') => ({
    action: 'record',
    origin,
    prices: items,
  });
  const MILK_NAME = 'Leite meio-gordo';
  const row = (extra: Record<string, unknown> = {}) => ({
    store: 'loja h1 beta',
    product: MILK_NAME,
    cents: 95,
    pack: '1 l',
    ...extra,
  });
  const dbOf = (name: string) =>
    t.query<{ source: string; confidence: string; price_cents: number; observed_on: string }>(
      `select pp.source, pp.confidence, pp.price_cents, to_char(pp.observed_on, 'YYYY-MM-DD') as observed_on from price_point pp
       join store_product sp on sp.id = pp.store_product_id join store st on st.id = sp.store_id
       where st.name = '${name}' order by pp.created_at, pp.id`,
    );
  const h2 = () =>
    t.query<Record<string, unknown>>(
      `select pp.*, sp.item_key, sp.pack_size from price_point pp
       join store_product sp on sp.id = pp.store_product_id join store st on st.id = sp.store_id
       where st.name like 'Loja H2%' order by pp.id`,
    );

  it('web saves as source web with low confidence; B then sees it; H2 is untouched', async () => {
    const before = await h2();
    const r = await call('a', rec([row()]));
    expect(r.isError).toBe(false);
    expect(r.json).toMatchObject({ v: 1, saved: 1, dup: 0, failed: [] });
    const rows = (await dbOf('Loja H1 Beta')).filter((x) => x.source === 'web');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ source: 'web', confidence: 'low', price_cents: 95 });
    expect(await h2()).toEqual(before);
    const stale = await call('b', { action: 'stale', store: 'Loja H1 Beta' });
    expect(stale.text).not.toContain('"unpriced"');
    expect((await call('b', { action: 'estimate' })).text).toBe(
      (await call('a', { action: 'estimate' })).text,
    );
  });

  it('a resend is dup, not a second row', async () => {
    const r = await call('a', rec([row()]));
    expect(r.isError).toBe(false);
    expect(r.json).toMatchObject({ saved: 0, dup: 1, failed: [] });
    expect((await dbOf('Loja H1 Beta')).filter((x) => x.source === 'web')).toHaveLength(1);
  });

  it('user saves as source claude with medium confidence', async () => {
    const r = await call('a', rec([row({ cents: 110, pack: '1,5 l', on: '2026-11-20' })], 'user'));
    expect(r.json).toMatchObject({ saved: 1 });
    const rows = await dbOf('Loja H1 Beta');
    expect(rows.find((x) => x.source === 'claude')).toMatchObject({
      confidence: 'medium',
      observed_on: '2026-11-20',
    });
  });

  it('saves the good items and reports the bad ones by index', async () => {
    const r = await call(
      'a',
      rec([
        row({ cents: 96, pack: '2 l' }),
        row({ product: 'Nenhum produto assim' }),
        row({ store: 'Loja inexistente' }),
        row({ pack: '500 g' }),
        row({ pack: 'muito', cents: 1.5 }),
        row({ on: '2026-11-01' }),
        row({ cents: 120, pack: '3 l', promoUntil: '2026-12-10', promoMinPacks: 2 }),
      ]),
    );
    expect(r.isError).toBe(false);
    expect(r.json.saved).toBe(1);
    const failed = r.json.failed as [number, string, Record<string, unknown>?][];
    expect(failed.map((f) => [f[0], f[1]])).toEqual([
      [1, 'unknownProduct'],
      [2, 'unknownStore'],
      [3, 'invalid'],
      [4, 'invalid'],
      [5, 'invalid'],
      [6, 'noRegular'],
    ]);
    expect(failed[2]?.[2]).toMatchObject({ issues: [{ code: 'badUnit', unit: 'ml' }] });
    expect(JSON.stringify(failed[4]?.[2])).toContain('tooOld');
    expect(r.json.stores).toEqual(stores('H1'));
    expect(estimateTokens(r.text)).toBeLessThanOrEqual(800);
  });

  it('a jump is refused with ref and new, then accepted with confirm', async () => {
    const jump = row({ cents: 900, pack: '1 l' });
    const r = await call('a', rec([jump]));
    expect(r.isError).toBe(true);
    const f = (r.json.failed as [number, string, { ref: unknown; new: unknown }][])[0];
    expect(f?.[1]).toBe('priceJump');
    expect(f?.[2].ref).toEqual([95, 'l']);
    expect(f?.[2].new).toEqual([900, 'l']);
    const ok = await call('a', rec([{ ...jump, confirm: true }]));
    expect(ok.json).toMatchObject({ saved: 1 });
  });

  it('a jump against another store prices the first time a pack is seen', async () => {
    const r = await call(
      'a',
      rec([row({ store: 'Loja H1 Alfa', product: 'Arroz cru', cents: 5000, pack: '500 g' })]),
    );
    expect(r.isError).toBe(true);
    expect((r.json.failed as unknown[][])[0]?.[1]).toBe('priceJump');
  });

  it('web prices older than 7 days are tooOld with max 7', async () => {
    const r = await call('a', rec([row({ on: '2026-11-20', cents: 97 })]));
    expect(JSON.stringify(r.json.failed)).toContain('"max":7');
  });

  it('a C call naming an H1 store gets the same bytes as a never-existing name', async () => {
    const h1 = await call('c', rec([row({ store: 'Loja H1 Alfa' })]));
    const none = await call('c', rec([row({ store: 'Loja nunca existiu' })]));
    expect(h1.isError).toBe(true);
    expect(h1.text).toBe(none.text);
    expect(h1.text).not.toContain('H1');
  });

  it('a bad shape returns the shape once', async () => {
    const r = await call('a', rec([{ store: 'x', nope: 1 }]));
    expect(r.json.shape).toEqual(expect.stringContaining('store,product,cents'));
  });
});
