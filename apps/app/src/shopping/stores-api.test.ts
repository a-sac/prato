import { describe, expect, it, vi } from 'vitest';
import { StoresLoadError, createStoresApi } from './stores-api.ts';

const json = (status: number, body: unknown) =>
  Promise.resolve(new Response(JSON.stringify(body), { status }));

describe('stores api (060d)', () => {
  it('parses the list and rejects a malformed body', async () => {
    const ok = createStoresApi(() => json(200, { stores: [{ id: 'a', name: 'Loja Um' }] }));
    await expect(ok.list()).resolves.toEqual([{ id: 'a', name: 'Loja Um' }]);
    const bad = createStoresApi(() => json(200, { stores: [{ id: 1 }] }));
    await expect(bad.list()).rejects.toBeInstanceOf(StoresLoadError);
    const down = createStoresApi(() => Promise.reject(new Error('offline')));
    await expect(down.list()).rejects.toMatchObject({ status: 0 });
    const err = createStoresApi(() => json(500, {}));
    await expect(err.list()).rejects.toMatchObject({ status: 500 });
  });

  it('create, rename and archive map results and error codes', async () => {
    const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
    const api = createStoresApi(fetchMock);
    fetchMock.mockReturnValueOnce(json(201, { store: { id: 'a', name: 'X' }, created: true }));
    await expect(api.create('X')).resolves.toEqual({
      ok: true,
      store: { id: 'a', name: 'X' },
      created: true,
    });
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ method: 'POST', body: '{"name":"X"}' });
    fetchMock.mockReturnValueOnce(json(409, { code: 'STORE_NAME_TAKEN' }));
    await expect(api.rename('a', 'Y')).resolves.toEqual({
      ok: false,
      error: { status: 409, code: 'STORE_NAME_TAKEN' },
    });
    expect(fetchMock.mock.calls[1]?.[0]).toBe('/api/stores/a');
    fetchMock.mockReturnValueOnce(Promise.resolve(new Response(null, { status: 204 })));
    await expect(api.archive('a')).resolves.toEqual({ ok: true });
    fetchMock.mockRejectedValueOnce(new Error('offline'));
    await expect(api.archive('a')).resolves.toEqual({ ok: false, error: 'network' });
    fetchMock.mockReturnValueOnce(json(200, { nope: 1 }));
    await expect(api.create('X')).resolves.toMatchObject({ ok: false });
  });

  const point = {
    pointId: 'pt-1',
    priceCents: 189,
    unitPrice: { cents: 189, per: 'kg' },
    observedOn: '2026-12-10',
    source: 'manual',
    confidence: 'high',
    freshness: 'fresh',
    promo: null,
  };
  const product = {
    storeProductId: 'sp-1',
    key: 'food:arroz-cru',
    name: 'Arroz cru',
    label: null,
    unit: 'g',
    packSize: 1000,
    loose: false,
    price: point,
  };

  it('prices parses a valid body and calls the store prices URL', async () => {
    const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(() =>
      json(200, {
        store: { id: 'a/b', name: 'X' },
        products: [
          product,
          { ...product, storeProductId: 'sp-2', price: null, label: 'bio', loose: true },
          {
            ...product,
            storeProductId: 'sp-3',
            price: { ...point, promo: { priceCents: 149, until: '2026-12-20', minPacks: 2 } },
          },
        ],
      }),
    );
    const res = await createStoresApi(fetchMock).prices('a/b');
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/stores/a%2Fb/prices');
    expect(res.store).toEqual({ id: 'a/b', name: 'X' });
    expect(res.products[0]?.price).toMatchObject({ priceCents: 189, unitPrice: { per: 'kg' } });
    expect(res.products[1]).toMatchObject({ price: null, label: 'bio', loose: true });
    expect(res.products[2]?.price?.promo).toEqual({
      priceCents: 149,
      until: '2026-12-20',
      minPacks: 2,
    });
  });

  it('prices rejects malformed bodies, bad enums, a non-200 and a network failure', async () => {
    const bodies: unknown[] = [
      null,
      { store: { id: 'a', name: 'X' } },
      { store: { id: 1 }, products: [] },
      { store: { id: 'a', name: 'X' }, products: ['nope'] },
      { store: { id: 'a', name: 'X' }, products: [{ ...product, unit: 'kg' }] },
      { store: { id: 'a', name: 'X' }, products: [{ ...product, packSize: 'x' }] },
      {
        store: { id: 'a', name: 'X' },
        products: [{ ...product, price: { ...point, source: 'x' } }],
      },
      {
        store: { id: 'a', name: 'X' },
        products: [{ ...product, price: { ...point, unitPrice: null } }],
      },
      { store: { id: 'a', name: 'X' }, products: [{ ...product, price: { ...point, promo: 3 } }] },
      {
        store: { id: 'a', name: 'X' },
        products: [
          { ...product, price: { ...point, promo: { priceCents: 1, until: 2, minPacks: 1 } } },
        ],
      },
    ];
    for (const body of bodies) {
      await expect(createStoresApi(() => json(200, body)).prices('a')).rejects.toBeInstanceOf(
        StoresLoadError,
      );
    }
    await expect(createStoresApi(() => json(404, {})).prices('a')).rejects.toMatchObject({
      status: 404,
    });
    await expect(
      createStoresApi(() => Promise.reject(new Error('offline'))).prices('a'),
    ).rejects.toMatchObject({ status: 0 });
  });

  it('recordPrice posts the input and maps 201, errors and a network failure', async () => {
    const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
    const api = createStoresApi(fetchMock);
    const input = { storeId: 's', key: 'food:arroz-cru', priceCents: 189, packSize: 500 };
    fetchMock.mockReturnValueOnce(json(201, { storeProductId: 'sp-9' }));
    await expect(api.recordPrice(input)).resolves.toEqual({ ok: true, storeProductId: 'sp-9' });
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/prices');
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({
      method: 'POST',
      body: JSON.stringify(input),
    });
    fetchMock.mockReturnValueOnce(json(404, { code: 'PRODUCT_NOT_FOUND' }));
    await expect(api.recordPrice(input)).resolves.toEqual({
      ok: false,
      error: { status: 404, code: 'PRODUCT_NOT_FOUND' },
    });
    fetchMock.mockReturnValueOnce(json(201, { nope: 1 }));
    await expect(api.recordPrice(input)).resolves.toEqual({
      ok: false,
      error: { status: 201, code: undefined },
    });
    fetchMock.mockRejectedValueOnce(new Error('offline'));
    await expect(api.recordPrice(input)).resolves.toEqual({ ok: false, error: 'network' });
  });

  it('recordPrice returns the previous price on a 409 PRICE_JUMP', async () => {
    const api = createStoresApi(() => json(409, { code: 'PRICE_JUMP', previous: point }));
    const res = await api.recordPrice({ storeId: 's', key: 'k', priceCents: 900 });
    expect(res).toMatchObject({
      ok: false,
      error: { status: 409, code: 'PRICE_JUMP' },
      previous: { pointId: 'pt-1', priceCents: 189 },
    });
    const none = createStoresApi(() => json(409, { code: 'PRICE_JUMP', previous: null }));
    await expect(
      none.recordPrice({ storeId: 's', key: 'k', priceCents: 900 }),
    ).resolves.toMatchObject({ ok: false, previous: null });
    const bad = createStoresApi(() => json(409, { code: 'PRICE_JUMP', previous: { pointId: 1 } }));
    const res2 = await bad.recordPrice({ storeId: 's', key: 'k', priceCents: 900 });
    expect(res2).toEqual({ ok: false, error: { status: 409, code: 'PRICE_JUMP' } });
    const other = createStoresApi(() => json(409, { code: 'OTHER' }));
    const res3 = await other.recordPrice({ storeId: 's', key: 'k', priceCents: 900 });
    expect(res3).not.toHaveProperty('previous');
  });

  it('deletePrice maps 204, error codes and a network failure', async () => {
    const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
    const api = createStoresApi(fetchMock);
    fetchMock.mockReturnValueOnce(Promise.resolve(new Response(null, { status: 204 })));
    await expect(api.deletePrice('pt/1')).resolves.toEqual({ ok: true });
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/prices/pt%2F1');
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ method: 'DELETE' });
    fetchMock.mockReturnValueOnce(json(404, { code: 'PRICE_NOT_FOUND' }));
    await expect(api.deletePrice('x')).resolves.toEqual({
      ok: false,
      error: { status: 404, code: 'PRICE_NOT_FOUND' },
    });
    fetchMock.mockRejectedValueOnce(new Error('offline'));
    await expect(api.deletePrice('x')).resolves.toEqual({ ok: false, error: 'network' });
  });
});
