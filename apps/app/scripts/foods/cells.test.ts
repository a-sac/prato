import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { cleanSourceName, normaliseHeader, parseCell } from './cells.ts';

const runs = { numRuns: 200, seed: 2022 };
const pad = fc.stringMatching(/^[ \t\n]{0,3}$/);
const mixCase = (s: string, flips: readonly boolean[]): string =>
  Array.from(s)
    .map((c, i) => (flips[i % flips.length] ? c.toUpperCase() : c))
    .join('');
const flipsArb = fc.array(fc.boolean(), { minLength: 1, maxLength: 8 });

describe('parseCell', () => {
  it('maps the table rows', () => {
    expect(parseCell(4.5)).toEqual({ value: 4.5 });
    expect(parseCell(0)).toEqual({ value: 0 });
    expect(parseCell('4,41')).toEqual({ value: 4.41 });
    expect(parseCell(' 7.5 ')).toEqual({ value: 7.5 });
    expect(parseCell('< 0,5')).toEqual({ value: 0, censored: { lt: 0.5 } });
    expect(parseCell('<0.1')).toEqual({ value: 0, censored: { lt: 0.1 } });
    expect(parseCell('Traces')).toEqual({ value: 0, censored: 'trace' });
    expect(parseCell('VESTÍGIOS')).toEqual({ value: 0, censored: 'trace' });
    expect(parseCell(null)).toEqual({ value: null });
  });
  it('rejects everything else', () => {
    for (const c of [
      -1,
      Number.NaN,
      Infinity,
      new Date(0),
      true,
      'abc',
      '-3',
      '1e3',
      '1,2,3',
      '<',
      '< -1',
      '1 2',
    ]) {
      expect(parseCell(c)).toEqual({ error: 'badCell' });
    }
  });
  it('C1: numbers with . or , and padding', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0, max: 1e6, noNaN: true }),
        fc.boolean(),
        pad,
        pad,
        (n, comma, a, b) => {
          const s = n.toFixed(3);
          const text = comma ? s.replace('.', ',') : s;
          expect(parseCell(`${a}${text}${b}`)).toEqual({ value: Number(s) });
        },
      ),
      runs,
    );
  });
  it('C2: unknown tokens are null, never 0', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('', '-', '–', '—', 'nd', 'n.d.', 'na'),
        flipsArb,
        pad,
        pad,
        (t, flips, a, b) => {
          expect(parseCell(`${a}${mixCase(t, flips)}${b}`)).toEqual({ value: null });
        },
      ),
      runs,
    );
  });
  it('C3: traces and < x give 0 with a censored flag', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('traces', 'trace', 'tr', 'vestígios'),
        flipsArb,
        pad,
        (t, flips, a) => {
          expect(parseCell(`${a}${mixCase(t, flips)}${a}`)).toEqual({
            value: 0,
            censored: 'trace',
          });
        },
      ),
      runs,
    );
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 99999 }), fc.boolean(), pad, (n, comma, sp) => {
        const x = (n / 100).toFixed(2);
        const text = comma ? x.replace('.', ',') : x;
        expect(parseCell(`<${sp}${text}`)).toEqual({ value: 0, censored: { lt: Number(x) } });
      }),
      runs,
    );
  });
  it('C4: other strings are badCell and never throw', () => {
    fc.assert(
      fc.property(fc.string(), (s) => {
        expect(parseCell(`q${s}`)).toEqual({ error: 'badCell' });
      }),
      runs,
    );
  });
});

describe('normaliseHeader and cleanSourceName', () => {
  it('folds whitespace and slashes', () => {
    expect(normaliseHeader('  Glucides (g/100 g) ')).toBe('Glucides (g 100 g)');
    expect(normaliseHeader('Energie (kcal\n/100  g)')).toBe('Energie (kcal 100 g)');
  });
  it('collapses whitespace in names', () => {
    expect(cleanSourceName(' Pain\n de  mie \r\n')).toBe('Pain de mie');
  });
});
