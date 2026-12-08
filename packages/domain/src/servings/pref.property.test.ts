import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { DEFAULT_PORTION_PREF, PREF_SCALES } from './bounds';
import { parsePortionPref, toPortionPref } from './pref';
import { validateEaterProfile } from './validate';

const runs = { numRuns: 300 };

describe('parsePortionPref', () => {
  it('accepts exactly the PREF_SCALES grid', () => {
    fc.assert(
      fc.property(fc.double({ noNaN: false }), (x) => {
        expect(parsePortionPref({ scale: x }).ok).toBe(PREF_SCALES.includes(x));
      }),
      runs,
    );
  });
  it('accepts every grid value', () => {
    for (const s of PREF_SCALES) {
      expect(parsePortionPref({ scale: s })).toEqual({ ok: true, value: { scale: s } });
    }
  });
  it('rejects extra keys and non-objects', () => {
    fc.assert(
      fc.property(fc.string({ minLength: 1 }), (k) => {
        fc.pre(k !== 'scale');
        expect(parsePortionPref({ scale: 1, [k]: 1 }).ok).toBe(false);
      }),
      runs,
    );
    for (const bad of [null, undefined, [], [1], '1', 1, { scale: '1' }, {}, { scale: null }]) {
      const r = parsePortionPref(bad);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error).toBe('INVALID_PORTION');
    }
  });
  it('reports scaleIssues codes', () => {
    const codes = (x: unknown) => {
      const r = parsePortionPref({ scale: x });
      return r.ok ? [] : (r.issues ?? []).map((i) => i.code);
    };
    expect(codes(Number.NaN)).toEqual(['notFinite']);
    expect(codes(3)).toEqual(['outOfBounds']);
    expect(codes(1.1)).toEqual(['badStep']);
  });
});

describe('toPortionPref', () => {
  it('is total, on the grid, identity on the grid and 1 elsewhere', () => {
    fc.assert(
      fc.property(fc.anything(), (raw) => {
        const p = toPortionPref(raw);
        expect(PREF_SCALES).toContain(p.scale);
        if (typeof raw === 'number' && PREF_SCALES.includes(raw)) expect(p.scale).toBe(raw);
        else expect(p).toEqual(DEFAULT_PORTION_PREF);
        expect(parsePortionPref(p).ok).toBe(true);
        expect(
          validateEaterProfile({ kind: 'noPlan', memberId: 'p', pref: p }, {
            key: { dayIndex: 0, slot: 'lunch' },
          } as never).ok,
        ).toBe(true);
      }),
      runs,
    );
  });
  it('maps stored garbage to the default', () => {
    for (const raw of [0.3, 'NaN', null, undefined, Number.NaN, '1', 2.25]) {
      expect(toPortionPref(raw)).toEqual({ scale: 1 });
    }
  });
});
