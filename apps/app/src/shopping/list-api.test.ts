import { describe, expect, it, vi } from 'vitest';
import { itemBody, shoppingBody } from '@/test/fake-shopping';
import {
  createShoppingApi,
  parseShopping,
  ShoppingLoadError,
  ShoppingParseError,
} from './list-api';
import { LIST_POLL_MS, shoppingQuery } from './list-query';

const json = (body: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json', ...(init.headers as object) },
    ...init,
  });

describe('parseShopping', () => {
  it('accepts a well-formed body', () => {
    const body = shoppingBody({ items: [itemBody('a')] });
    expect(parseShopping(body)).toEqual(body);
  });

  it('fails closed on a bad aisle, unit, origin or week count', () => {
    const ok = shoppingBody({ items: [itemBody('a')] });
    const bad = (patch: object) => ({ ...ok, items: [{ ...ok.items[0], ...patch }] });
    for (const p of [
      { aisle: 'x' },
      { unit: 'kg' },
      { origins: ['x'] },
      { qty: '1' },
      { key: 'x' },
    ])
      expect(() => parseShopping(bad(p))).toThrow(ShoppingParseError);
    expect(() => parseShopping({ ...ok, weeks: [ok.weeks[0]] })).toThrow(ShoppingParseError);
    expect(() => parseShopping(null)).toThrow(ShoppingParseError);
  });
});

describe('createShoppingApi', () => {
  it('sends If-None-Match and answers a 304 with the cached body', async () => {
    const body = shoppingBody({ items: [itemBody('a')] });
    const fetchImpl = vi
      .fn<(url: string, init?: RequestInit) => Promise<Response>>()
      .mockResolvedValueOnce(json(body, { headers: { etag: '"v1"' } }))
      .mockResolvedValueOnce(new Response(null, { status: 304 }));
    const api = createShoppingApi(fetchImpl);
    expect(await api.get()).toEqual(body);
    expect(await api.get()).toEqual(body);
    const headers = fetchImpl.mock.calls[1]?.[1]?.headers as Record<string, string>;
    expect(headers['if-none-match']).toBe('"v1"');
  });

  it('throws a load error with the status', async () => {
    const api = createShoppingApi(() => Promise.resolve(new Response('x', { status: 500 })));
    await expect(api.get()).rejects.toBeInstanceOf(ShoppingLoadError);
    const net = createShoppingApi(() => Promise.reject(new Error('down')));
    await expect(net.get()).rejects.toMatchObject({ status: 0 });
  });

  it('ops returns the body and ignored; errors carry status and code only', async () => {
    const body = shoppingBody();
    const ok = createShoppingApi(() => Promise.resolve(json({ ...body, ignored: 2 })));
    expect(await ok.ops([{ op: 'check', id: 'a', value: true, at: 1 }])).toEqual({
      ok: true,
      body,
      ignored: 2,
    });
    const bad = createShoppingApi(() =>
      Promise.resolve(json({ code: 'INVALID_BODY', detail: 'secret' }, { status: 400 })),
    );
    expect(await bad.ops([])).toEqual({ ok: false, error: { status: 400, code: 'INVALID_BODY' } });
    const net = createShoppingApi(() => Promise.reject(new Error('down')));
    expect(await net.ops([])).toEqual({ ok: false, error: 'network' });
  });

  it('generate posts the rev to the week path', async () => {
    const fetchImpl = vi.fn(() => Promise.resolve(json(shoppingBody())));
    const api = createShoppingApi(fetchImpl);
    const res = await api.generate('2025-12-08', 3);
    expect(res.ok).toBe(true);
    const calls = fetchImpl.mock.calls as unknown as [string, RequestInit][];
    expect(calls[0]?.[0]).toBe('/api/shopping/2025-12-08/generate');
    expect(calls[0]?.[1].body).toBe(JSON.stringify({ rev: 3 }));
    const stale = createShoppingApi(() =>
      Promise.resolve(json({ code: 'LIST_STALE' }, { status: 409 })),
    );
    expect(await stale.generate('2025-12-08', null)).toEqual({
      ok: false,
      error: { status: 409, code: 'LIST_STALE' },
    });
  });
});

describe('shoppingQuery', () => {
  it('polls every 3 s unless a write is in flight', () => {
    const q = shoppingQuery({ get: vi.fn(), ops: vi.fn(), generate: vi.fn() }, () => false);
    const interval = q.refetchInterval as unknown as () => number | false;
    expect(interval()).toBe(LIST_POLL_MS);
    const busy = shoppingQuery({ get: vi.fn(), ops: vi.fn(), generate: vi.fn() }, () => true);
    expect((busy.refetchInterval as unknown as () => number | false)()).toBe(false);
    expect(q.refetchIntervalInBackground).toBe(false);
  });
});
