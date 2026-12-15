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
});
