import { describe, expect, it, vi } from 'vitest';
import { fakeSample } from '@/test/fake-week';
import { createWeekApi, parseSampleBody, WeekLoadError, WeekParseError } from './api';

describe('week api sample (028g AC15)', () => {
  it('reads GET /api/weeks/sample with same-origin credentials', async () => {
    const fetchImpl = vi.fn(() =>
      Promise.resolve(new Response(JSON.stringify(fakeSample()), { status: 200 })),
    );
    const api = createWeekApi(fetchImpl);
    expect(await api.sample()).toEqual(fakeSample());
    expect(fetchImpl).toHaveBeenCalledWith('/api/weeks/sample', {
      method: 'GET',
      credentials: 'same-origin',
      headers: { accept: 'application/json' },
    });
  });

  it('reads { empty: true }', () => {
    expect(parseSampleBody({ empty: true })).toEqual({ empty: true });
  });

  it('throws WeekLoadError on a network failure, a 429 or a 500', async () => {
    const down = createWeekApi(() => Promise.reject(new Error('offline')));
    await expect(down.sample()).rejects.toEqual(new WeekLoadError(0));
    for (const status of [429, 500]) {
      const api = createWeekApi(() =>
        Promise.resolve(new Response(JSON.stringify({ code: 'RATE_LIMITED' }), { status })),
      );
      await expect(api.sample()).rejects.toBeInstanceOf(WeekLoadError);
    }
  });

  it('keeps retry-after on a 429 so the strip can retry when the window allows', async () => {
    const limited = createWeekApi(() =>
      Promise.resolve(
        new Response(JSON.stringify({ code: 'RATE_LIMITED' }), {
          status: 429,
          headers: { 'retry-after': '12' },
        }),
      ),
    );
    await expect(limited.sample()).rejects.toMatchObject({ status: 429, retryAfterS: 12 });
    const noHeader = createWeekApi(() => Promise.resolve(new Response('', { status: 429 })));
    await expect(noHeader.sample()).rejects.toMatchObject({ status: 429, retryAfterS: undefined });
  });

  it('fails closed on a malformed body', () => {
    const ok = fakeSample();
    const bad: unknown[] = [
      null,
      [],
      { empty: false },
      { ...ok, people: -1 },
      { ...ok, known: '1' },
      { ...ok, days: [{ date: 'x', meals: [] }] },
      { ...ok, days: [{ date: '2026-03-09', meals: [{ meal: 'brunch', name: 'X' }] }] },
      { ...ok, days: [{ date: '2026-03-09', meals: [{ meal: 'lunch', name: 3 }] }] },
    ];
    for (const b of bad) expect(() => parseSampleBody(b)).toThrow(WeekParseError);
  });

  it('keeps only the known fields', () => {
    const parsed = parseSampleBody({ ...fakeSample(), why: ['x'], extra: 1 });
    expect(Object.keys(parsed).sort()).toEqual(['days', 'known', 'new', 'people', 'start']);
  });
});
