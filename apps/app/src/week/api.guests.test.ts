import { describe, expect, it, vi } from 'vitest';
import { weekFor } from '@/test/fake-week';
import { createWeekApi, parseWeekBody } from './api';

describe('week api guests (036b)', () => {
  it('parseWeekBody reads guests, and a missing key reads as []', () => {
    const week = weekFor('2026-03-02');
    const entry = {
      date: '2026-03-04',
      meal: 'dinner',
      adults: 2,
      children: 1,
      scale: 1,
      label: null,
    };
    expect(parseWeekBody({ week: { ...week, guests: [entry] } })?.guests).toEqual([entry]);
    const without: Record<string, unknown> = { ...week };
    delete without.guests;
    expect(parseWeekBody({ week: without })?.guests).toEqual([]);
    expect(() =>
      parseWeekBody({ week: { ...week, guests: [{ ...entry, meal: 'brunch' }] } }),
    ).toThrow();
  });

  it('setGuests PUTs { rev, guests } to the guests path', async () => {
    const week = weekFor('2026-03-02');
    const fetchImpl = vi.fn(() =>
      Promise.resolve(new Response(JSON.stringify({ week }), { status: 200 })),
    );
    const api = createWeekApi(fetchImpl);
    const guests = { adults: 1, children: 0, scale: 1, label: null };
    const r = await api.setGuests('2026-03-02', 'a:b', guests, 3);
    expect(r.ok).toBe(true);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/weeks/2026-03-02/meals/a%3Ab/guests');
    expect(init.method).toBe('PUT');
    expect(JSON.parse(init.body as string)).toEqual({ rev: 3, guests });
  });
});
