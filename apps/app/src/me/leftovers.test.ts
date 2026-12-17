import { describe, expect, it, vi } from 'vitest';
import { createLeftoversApi, parseLeftovers } from './leftovers.ts';

describe('parseLeftovers', () => {
  it('accepts booleans only', () => {
    for (const v of [true, false])
      expect(parseLeftovers({ leftovers: { eatsLeftovers: v } })).toEqual({ eatsLeftovers: v });
    for (const bad of [
      null,
      {},
      { leftovers: null },
      { leftovers: { eatsLeftovers: 'true' } },
      { leftovers: { eatsLeftovers: 1 } },
      { leftovers: {} },
      [],
    ]) {
      expect(() => parseLeftovers(bad)).toThrow();
    }
  });
  it('drops extra keys', () => {
    expect(
      parseLeftovers({ leftovers: { eatsLeftovers: false, personId: 'x' }, other: 1 }),
    ).toEqual({ eatsLeftovers: false });
  });
});

describe('createLeftoversApi', () => {
  const res = (status: number, body: unknown) =>
    Promise.resolve(new Response(JSON.stringify(body), { status }));

  it('set sends only { eatsLeftovers } to /api/me/leftovers', async () => {
    const f = vi.fn<(u: string, i?: RequestInit) => Promise<Response>>(() =>
      res(200, { leftovers: { eatsLeftovers: false } }),
    );
    const out = await createLeftoversApi(f).set(false);
    expect(out).toEqual({ ok: true, leftovers: { eatsLeftovers: false } });
    expect(f.mock.calls[0]?.[0]).toBe('/api/me/leftovers');
    expect(f.mock.calls[0]?.[1]?.method).toBe('PATCH');
    expect(f.mock.calls[0]?.[1]?.body).toBe('{"eatsLeftovers":false}');
  });
  it('set reports status, network failure and malformed success as failures', async () => {
    expect(
      await createLeftoversApi(() => res(400, { code: 'INVALID_LEFTOVERS' })).set(true),
    ).toEqual({ ok: false, error: { status: 400 } });
    expect(await createLeftoversApi(() => Promise.reject(new Error('x'))).set(true)).toEqual({
      ok: false,
      error: 'network',
    });
    expect(
      (await createLeftoversApi(() => res(200, { leftovers: { eatsLeftovers: 'no' } })).set(true))
        .ok,
    ).toBe(false);
  });
  it('get throws on non-200, network and malformed bodies', async () => {
    await expect(createLeftoversApi(() => res(500, {})).get()).rejects.toThrow();
    await expect(createLeftoversApi(() => Promise.reject(new Error('x'))).get()).rejects.toThrow();
    await expect(
      createLeftoversApi(() => res(200, { leftovers: { eatsLeftovers: 5 } })).get(),
    ).rejects.toThrow();
    expect(
      await createLeftoversApi(() => res(200, { leftovers: { eatsLeftovers: false } })).get(),
    ).toEqual({ eatsLeftovers: false });
  });
});
