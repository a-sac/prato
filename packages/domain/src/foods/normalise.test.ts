import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { normaliseName, per100g } from './normalise';

const runs = { numRuns: 200, seed: 2021 };
const val = fc.double({ min: 0, max: 1000, noNaN: true });
const valuesArb = fc.record({ a: fc.option(val, { nil: null }), b: fc.option(val, { nil: null }) });
const closeTo = (x: number | null, y: number | null) =>
  x === null || y === null ? x === y : Math.abs(x - y) <= 1e-9 * Math.max(1, Math.abs(x));

describe('normaliseName', () => {
  it('folds case, diacritics, punctuation and whitespace', () => {
    expect(normaliseName('Pão')).toBe(normaliseName('pao'));
    expect(normaliseName('Grão-de-bico')).toBe('grao de bico');
    expect(normaliseName('  Arroz,  cozido! ')).toBe('arroz cozido');
  });
  it('P6: idempotent and invariant under case', () => {
    fc.assert(
      fc.property(fc.string(), (s) => {
        const n = normaliseName(s);
        expect(normaliseName(n)).toBe(n);
        expect(normaliseName(s.toUpperCase())).toBe(normaliseName(s.toLowerCase()));
      }),
      runs,
    );
  });
});

describe('per100g', () => {
  it('P3: linear, round-trips, preserves null', () => {
    fc.assert(
      fc.property(valuesArb, fc.double({ min: 1, max: 1000, noNaN: true }), (v, b) => {
        const r = per100g(v, { grams: b });
        if (!r.ok) throw new Error('expected ok');
        const back = per100g(r.value, { grams: 10000 / b });
        if (!back.ok) throw new Error('expected ok');
        expect(closeTo(back.value.a, v.a) && closeTo(back.value.b, v.b)).toBe(true);
        expect(r.value.a === null).toBe(v.a === null);
        if (v.a !== null && r.value.a !== null)
          expect(closeTo(r.value.a, (v.a * 100) / b)).toBe(true);
      }),
      runs,
    );
  });
  it('divides by density for a 100 ml basis; density 1 equals grams', () => {
    expect(per100g({ a: 50, b: null }, { ml: 100, densityGPerMl: 2 })).toEqual({
      ok: true,
      value: { a: 25, b: null },
    });
    expect(per100g({ a: 7 }, { ml: 100, densityGPerMl: 1 })).toEqual(
      per100g({ a: 7 }, { grams: 100 }),
    );
  });
  it('rejects non-positive or non-finite bases and densities', () => {
    for (const b of [
      { grams: 0 },
      { grams: -1 },
      { grams: NaN },
      { grams: Infinity },
      { ml: 0, densityGPerMl: 1 },
      { ml: 100, densityGPerMl: 0 },
      { ml: 100, densityGPerMl: NaN },
      { ml: NaN, densityGPerMl: 1 },
    ]) {
      expect(per100g({ a: 1 }, b)).toEqual({ ok: false, error: 'badBasis' });
    }
  });
});
