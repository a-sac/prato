import { describe, expect, it, vi } from 'vitest';
import { createProductsApi, parseProductList, ProductsParseError } from './api';

const json = (status: number, body: unknown) =>
  Promise.resolve(new Response(JSON.stringify(body), { status }));

describe('products api', () => {
  it('parses the list strictly', () => {
    const row = {
      key: 'food:leite-meio-gordo',
      custom: null,
      usage: { freq: 2, lastWeek: '2026-12-07' },
      recurring: { everyWeeks: 2, qty: 1, from: '2026-12-07' },
    };
    expect(parseProductList({ products: [row] })[0]).toMatchObject({
      recurring: { everyWeeks: 2 },
    });
    expect(() => parseProductList({ products: [{ ...row, key: 'x' }] })).toThrow(
      ProductsParseError,
    );
    expect(() =>
      parseProductList({ products: [{ ...row, recurring: { everyWeeks: 3, qty: 1, from: 'x' } }] }),
    ).toThrow(ProductsParseError);
  });

  it('create posts exactly { name } and parses the product', async () => {
    const fetchImpl = vi.fn(() =>
      json(201, {
        created: true,
        product: {
          key: 'name:pilhas',
          name: 'Pilhas',
          aliases: [],
          aisle: 'other',
          unit: 'unit',
          source: 'custom',
        },
      }),
    );
    const res = await createProductsApi(fetchImpl).create('Pilhas');
    expect(res).toMatchObject({ ok: true, created: true, product: { key: 'name:pilhas' } });
    const init = (fetchImpl.mock.calls as unknown as [string, RequestInit][])[0]?.[1];
    expect(init?.body).toBe('{"name":"Pilhas"}');
  });

  it('create reports network and status errors without throwing', async () => {
    const down = createProductsApi(() => Promise.reject(new Error('x')));
    expect(await down.create('a')).toEqual({ ok: false, error: 'network' });
    const limit = createProductsApi(() => json(409, { code: 'PRODUCT_LIMIT' }));
    expect(await limit.create('a')).toEqual({
      ok: false,
      error: { status: 409, code: 'PRODUCT_LIMIT' },
    });
  });

  it('setRecurring PATCHes the encoded key with exactly { recurring }', async () => {
    const row = {
      key: 'name:cafe moido',
      custom: { name: 'Café moído', aisle: 'dryGoods' },
      usage: { freq: 0, lastWeek: null },
      recurring: { everyWeeks: 2, qty: 3, from: '2026-12-07' },
    };
    const fetchImpl = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(() =>
      json(200, row),
    );
    const api = createProductsApi(fetchImpl);
    const res = await api.setRecurring('name:cafe moido', { everyWeeks: 2, qty: 3 });
    expect(res).toMatchObject({ ok: true, row: { recurring: { everyWeeks: 2 } } });
    const [url, init] = fetchImpl.mock.calls[0] ?? [];
    expect(url).toBe('/api/products/name%3Acafe%20moido');
    expect(init?.method).toBe('PATCH');
    expect(JSON.parse(init?.body as string)).toEqual({ recurring: { everyWeeks: 2, qty: 3 } });
  });

  it('setRecurring maps errors to a status and never throws', async () => {
    expect(
      await createProductsApi(() => json(404, { code: 'PRODUCT_NOT_FOUND' })).setRecurring(
        'food:x',
        null,
      ),
    ).toEqual({ ok: false, error: { status: 404, code: 'PRODUCT_NOT_FOUND' } });
    expect(
      await createProductsApi(() => Promise.reject(new Error('x'))).setRecurring('food:x', null),
    ).toEqual({ ok: false, error: 'network' });
    expect(
      await createProductsApi(() => json(200, { nope: 1 })).setRecurring('food:x', null),
    ).toEqual({
      ok: false,
      error: { status: 200 },
    });
  });
});
