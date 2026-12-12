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
});
