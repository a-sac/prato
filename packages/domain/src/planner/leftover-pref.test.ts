import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parseLeftoverPref, toLeftoverPref } from './leftover-pref';

const runs = { numRuns: 300 };

describe('parseLeftoverPref', () => {
  it('accepts exactly one boolean key', () => {
    expect(parseLeftoverPref({ eatsLeftovers: true })).toEqual({
      ok: true,
      value: { eatsLeftovers: true },
    });
    expect(parseLeftoverPref({ eatsLeftovers: false })).toEqual({
      ok: true,
      value: { eatsLeftovers: false },
    });
  });
  it('rejects anything else with INVALID_LEFTOVERS', () => {
    for (const bad of [
      null,
      undefined,
      [],
      [true],
      'true',
      true,
      {},
      { eatsLeftovers: 'true' },
      { eatsLeftovers: 1 },
      { eatsLeftovers: null },
      { eatsLeftovers: true, personId: 'x' },
      { other: true },
    ]) {
      const r = parseLeftoverPref(bad);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error).toBe('INVALID_LEFTOVERS');
    }
  });
  it('rejects every extra key', () => {
    fc.assert(
      fc.property(fc.string({ minLength: 1 }), (k) => {
        fc.pre(k !== 'eatsLeftovers');
        expect(parseLeftoverPref({ eatsLeftovers: true, [k]: 1 }).ok).toBe(false);
      }),
      runs,
    );
  });
});

describe('toLeftoverPref', () => {
  it('is total: a boolean is kept, anything else reads as true', () => {
    fc.assert(
      fc.property(fc.anything(), (raw) => {
        const p = toLeftoverPref(raw);
        expect(p.eatsLeftovers).toBe(typeof raw === 'boolean' ? raw : true);
        expect(parseLeftoverPref(p).ok).toBe(true);
      }),
      runs,
    );
  });
});
