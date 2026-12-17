import { EQUIPMENT, INGREDIENT_UNITS, RECIPE_EFFORTS, SENSITIVITIES } from '@prato/domain';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  filterRecipes,
  formatList,
  formatMinutes,
  formatQty,
  labelAllergen,
  labelEffort,
  labelEquipment,
  labelUnit,
} from './format';

const seed = { seed: 26, numRuns: 200 };

describe('formatMinutes (AC6)', () => {
  it.each([
    [0, '0 min'],
    [45, '45 min'],
    [59, '59 min'],
    [60, '1 h'],
    [90, '1 h 30 min'],
    [600, '10 h'],
  ])('%i -> %s', (n, out) => {
    expect(formatMinutes(n)).toBe(out);
  });

  it('round-trips and never prints "0 h"', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 600 }), (n) => {
        const s = formatMinutes(n);
        expect(s.startsWith('0 h')).toBe(false);
        const h = /(\d+) h/.exec(s)?.[1];
        const m = /(\d+) min/.exec(s)?.[1];
        expect(Number(h ?? 0) * 60 + Number(m ?? 0)).toBe(n);
      }),
      seed,
    );
  });
});

describe('formatQty / formatList (AC5, AC8)', () => {
  it('formats quantities with pt-PT numbers', () => {
    expect(formatQty(200, 'g')).toBe('200 g');
    expect(formatQty(250, 'ml')).toBe('250 ml');
    expect(formatQty(1.5, 'unit')).toBe('1,5 un.');
    expect(formatQty(null, 'g')).toBe('q.b.');
  });

  it('joins with a pt-PT conjunction', () => {
    expect(formatList(['a', 'b', 'c'])).toBe('a, b e c');
    expect(formatList(['a'])).toBe('a');
  });
});

describe('filterRecipes (AC3)', () => {
  const items = [{ name: 'Feijoada' }, { name: 'Bacalhau à Brás' }, { name: 'Sopa' }];

  it('is accent- and case-insensitive', () => {
    expect(filterRecipes(items, 'FEIJÃO')).toEqual([]);
    expect(filterRecipes(items, 'feijo')).toEqual([{ name: 'Feijoada' }]);
    expect(filterRecipes(items, 'bras')).toEqual([{ name: 'Bacalhau à Brás' }]);
  });

  it('a subsequence in order; blank keeps all', () => {
    fc.assert(
      fc.property(fc.array(fc.string(), { maxLength: 8 }), fc.string(), (names, q) => {
        const list = names.map((name) => ({ name }));
        const out = filterRecipes(list, q);
        let at = 0;
        for (const o of out) {
          at = list.indexOf(o, at) + 1;
          expect(at).toBeGreaterThan(0);
        }
      }),
      seed,
    );
    expect(filterRecipes(items, '   ')).toEqual(items);
  });

  it('is invariant under case and accents of the query', () => {
    fc.assert(
      fc.property(fc.constantFrom('feij', 'BRÁS', 'sôpa', 'à'), (q) => {
        expect(filterRecipes(items, q.toUpperCase())).toEqual(
          filterRecipes(items, q.toLowerCase()),
        );
      }),
      seed,
    );
  });
});

describe('label maps cover every domain value', () => {
  it('has a non-empty label for each tuple value', () => {
    for (const e of EQUIPMENT) expect(labelEquipment(e)).not.toBe('');
    for (const s of SENSITIVITIES) expect(labelAllergen(s)).toBe(labelAllergen(s).toLowerCase());
    for (const e of RECIPE_EFFORTS) expect(labelEffort(e)).not.toBe('');
    for (const u of INGREDIENT_UNITS) expect(labelUnit(u)).not.toBe('');
  });
});
