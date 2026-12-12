import { describe, expect, it } from 'vitest';
import { countEstimates, formatDay, formatInstant, formatTarget, formatValue } from './format';
import { dietitian, estimate, syntheticContent } from '@/test/fake-plan';

describe('format', () => {
  it('formats range and point targets with their unit', () => {
    expect(formatTarget(dietitian(1800, 2000), 'kcal')).toBe('1800–2000\u00a0kcal');
    expect(formatTarget(dietitian(2000), 'kcal')).toBe('2000\u00a0kcal');
    expect(formatTarget(dietitian(1.5), 'proteinG')).toBe('1,5\u00a0g');
  });

  it('formats dates in pt-PT and omits unparsable ones', () => {
    expect(formatDay('2026-12-05')).toBe('5 de dezembro de 2026');
    expect(formatInstant('2026-12-01T10:00:00.000Z')).toBe('1 de dezembro de 2026');
    expect(formatDay('nope')).toBe('');
    expect(formatInstant('nope')).toBe('');
  });

  it('counts every non-dietitian target, derived included, in daily and slots', () => {
    const c = syntheticContent({
      daily: {
        rest: { kcal: estimate(1800, 2000), proteinG: dietitian(100) },
        training: { kcal: { ...dietitian(2000, 2200), source: 'derived' } },
      },
      slots: [
        {
          kind: 'lunch',
          dayTypes: ['rest'],
          exchanges: [],
          targets: { fatG: estimate(10, 20) },
        },
      ],
    });
    expect(countEstimates(c)).toBe(3);
  });

  it('shows notes-free leaf values on one line', () => {
    const names = new Map([['g', 'Grupo']]);
    expect(formatValue({ type: 'group', id: 'g' }, { names }).text).toBe('Grupo');
    expect(formatValue('a\nb', { names }).text).toBe('a / b');
    expect(formatValue(null, { names }).text).toBe('nenhum');
  });
});

describe('countEstimates single source (023d)', () => {
  it('counts a derived target and agrees with the domain projection marker', () => {
    const c = syntheticContent({
      daily: { rest: { kcal: { ...dietitian(1800, 2000), source: 'derived' } } },
      slots: [],
    });
    expect(countEstimates(c)).toBe(1);
    expect(countEstimates(syntheticContent())).toBe(0);
  });
});
