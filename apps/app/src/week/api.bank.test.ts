import { describe, expect, it, vi } from 'vitest';
import { weekFor } from '@/test/fake-week';
import { createWeekApi, parseWeekBody } from './api';

describe('week api bank ideas (027f)', () => {
  const base = weekFor('2026-03-02');

  it('reads bankId on a ref and leaves household recipes without it', () => {
    const body = {
      week: {
        ...base,
        recipes: {
          ...base.recipes,
          'bank:arroz-de-pato': { name: 'Arroz', totalMinutes: 40, bankId: 'arroz-de-pato' },
        },
      },
    };
    const parsed = parseWeekBody(body);
    expect(parsed?.recipes['bank:arroz-de-pato']?.bankId).toBe('arroz-de-pato');
    expect(parsed?.recipes['r-001']).not.toHaveProperty('bankId');
  });

  it('fails closed on a malformed bankId', () => {
    for (const bad of ['../x', 'A b', '', 3, null]) {
      const body = {
        week: { ...base, recipes: { 'bank:x': { name: 'X', totalMinutes: 1, bankId: bad } } },
      };
      expect(() => parseWeekBody(body)).toThrow();
    }
  });

  it('approve passes `adopted` through only when it is a positive integer', async () => {
    const respond = (adopted: unknown) =>
      createWeekApi(() =>
        Promise.resolve(new Response(JSON.stringify({ week: base, adopted }), { status: 200 })),
      ).approve('2026-03-02', 1, true);
    expect(await respond(2)).toMatchObject({ ok: true, adopted: 2 });
    expect(await respond(0)).not.toHaveProperty('adopted');
    expect(await respond('2')).not.toHaveProperty('adopted');
    const none = vi.fn(() => Promise.resolve(new Response(JSON.stringify({ week: base }))));
    expect(await createWeekApi(none).approve('2026-03-02', 1, true)).not.toHaveProperty('adopted');
  });
});
