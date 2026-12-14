import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { hashString, nextFloat, seedRng, type RngState } from './random';

function draw(seed: number, n: number): number[] {
  let s = seedRng(seed);
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const [v, next] = nextFloat(s);
    out.push(v);
    s = next;
  }
  return out;
}

describe('random', () => {
  it('is deterministic for the same seed', () => {
    fc.assert(
      fc.property(fc.integer(), fc.nat(50), (seed, n) => {
        expect(draw(seed, n)).toEqual(draw(seed, n));
      }),
    );
  });

  it('returns values in [0, 1)', () => {
    fc.assert(
      fc.property(fc.integer(), fc.nat(200), (seed, n) => {
        for (const v of draw(seed, n)) {
          expect(v).toBeGreaterThanOrEqual(0);
          expect(v).toBeLessThan(1);
        }
      }),
    );
  });

  it('does not mutate its input and returns a new state', () => {
    fc.assert(
      fc.property(fc.integer(), (seed) => {
        const s: RngState = seedRng(seed);
        const before = Number(s);
        const [, next] = nextFloat(s);
        expect(Number(s)).toBe(before);
        expect(next).not.toBe(s);
      }),
    );
  });

  it('maps any finite number to a uint32 state', () => {
    fc.assert(
      fc.property(fc.double({ noNaN: true, noDefaultInfinity: true }), (seed) => {
        const s = seedRng(seed);
        expect(Number.isInteger(s)).toBe(true);
        expect(s).toBeGreaterThanOrEqual(0);
        expect(s).toBeLessThan(2 ** 32);
      }),
    );
  });

  it('throws RangeError on non-finite seeds', () => {
    for (const bad of [NaN, Infinity, -Infinity]) {
      expect(() => seedRng(bad)).toThrow(RangeError);
    }
  });

  it('has a mean near 0.5 over 10k draws', () => {
    const values = draw(42, 10_000);
    const mean = values.reduce((a, b) => a + b, 0) / values.length;
    expect(Math.abs(mean - 0.5)).toBeLessThan(0.02);
  });
});

describe('hashString', () => {
  it('is FNV-1a over UTF-16 code units', () => {
    expect(hashString('')).toBe(0x811c9dc5);
    expect(hashString('a')).toBe(0xe40c292c);
    fc.assert(
      fc.property(fc.string(), (s) => {
        let h = 0x811c9dc5;
        for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
        expect(hashString(s)).toBe(h);
      }),
      { numRuns: 200 },
    );
  });
});
