import { PREF_SCALES } from '@prato/domain';
import { describe, expect, it, vi } from 'vitest';
import { t } from '@/i18n';
import { PORTION_LABEL, createPortionApi, parsePortion } from './portion.ts';

describe('PORTION_LABEL', () => {
  it('covers every PREF_SCALES value exactly, each with a catalog string', () => {
    expect(Object.keys(PORTION_LABEL).sort()).toEqual(PREF_SCALES.map(String).sort());
    for (const k of Object.values(PORTION_LABEL)) expect(t(k)).not.toBe(k);
  });
});

describe('parsePortion', () => {
  it('accepts grid values only', () => {
    for (const s of PREF_SCALES)
      expect(parsePortion({ portion: { scale: s } })).toEqual({ scale: s });
    for (const bad of [
      null,
      {},
      { portion: null },
      { portion: { scale: 3 } },
      { portion: { scale: '1' } },
      { portion: { scale: 0.3 } },
      [],
    ]) {
      expect(() => parsePortion(bad)).toThrow();
    }
  });
  it('drops extra keys', () => {
    expect(parsePortion({ portion: { scale: 1, personId: 'x' }, other: 1 })).toEqual({ scale: 1 });
  });
});

describe('createPortionApi', () => {
  const res = (status: number, body: unknown) =>
    Promise.resolve(new Response(JSON.stringify(body), { status }));

  it('set sends only { scale } to /api/me/portion', async () => {
    const f = vi.fn<(u: string, i?: RequestInit) => Promise<Response>>(() =>
      res(200, { portion: { scale: 1.5 } }),
    );
    const out = await createPortionApi(f).set(1.5);
    expect(out).toEqual({ ok: true, portion: { scale: 1.5 } });
    expect(f.mock.calls[0]?.[0]).toBe('/api/me/portion');
    expect(f.mock.calls[0]?.[1]?.method).toBe('PATCH');
    expect(f.mock.calls[0]?.[1]?.body).toBe('{"scale":1.5}');
  });
  it('set reports status, network failure and malformed success as failures', async () => {
    expect(await createPortionApi(() => res(400, { code: 'INVALID_PORTION' })).set(1)).toEqual({
      ok: false,
      error: { status: 400 },
    });
    expect(await createPortionApi(() => Promise.reject(new Error('x'))).set(1)).toEqual({
      ok: false,
      error: 'network',
    });
    expect((await createPortionApi(() => res(200, { portion: { scale: 9 } })).set(1)).ok).toBe(
      false,
    );
  });
  it('get throws on non-200, network and malformed bodies', async () => {
    await expect(createPortionApi(() => res(500, {})).get()).rejects.toThrow();
    await expect(createPortionApi(() => Promise.reject(new Error('x'))).get()).rejects.toThrow();
    await expect(
      createPortionApi(() => res(200, { portion: { scale: 5 } })).get(),
    ).rejects.toThrow();
    expect(await createPortionApi(() => res(200, { portion: { scale: 2 } })).get()).toEqual({
      scale: 2,
    });
  });
});
