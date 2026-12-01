import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { addDays } from '../dates';
import { dateArb, validHouseholdArb, validPersonArb } from '../../test/arbitraries/context';
import { defaultHouseholdContext, defaultPersonContext } from './defaults';
import { loadHouseholdContext, loadPersonContext, pruneContext } from './maintain';
import type { HouseholdContext, PersonContext } from './types';
import { validateHouseholdContext, validatePersonContext } from './validate';

const IDS = ['m-a', 'm-b'];
const runs = { numRuns: 200, seed: 2904 };
const today = '2028-03-15';

function deepFreeze<T>(v: T): T {
  if (typeof v === 'object' && v !== null) {
    for (const k of Object.keys(v)) deepFreeze((v as Record<string, unknown>)[k]);
    Object.freeze(v);
  }
  return v;
}

function value<T>(r: { ok: true; value: T } | { ok: false }): T {
  if (!r.ok) throw new Error('expected ok');
  return r.value;
}

/** JSON values plus objects that look like context docs, so validation paths get exercised. */
const jsonish = fc.oneof(
  fc.anything(),
  fc.jsonValue(),
  validHouseholdArb(IDS).map((d) => ({ ...d, extra: 1 })),
  validHouseholdArb(IDS).map((d) => ({ ...d, pattern: 3 })),
  fc.record({ v: fc.constant(1), modes: fc.anything() }),
);

describe('loadHouseholdContext (029b AC4)', () => {
  it('L2 null gives the defaults for the members', () => {
    expect(loadHouseholdContext(null, IDS, today)).toEqual({
      ok: true,
      value: defaultHouseholdContext(IDS),
    });
  });

  it('L1 a doc written for one member loads for two, and back', () => {
    fc.assert(
      fc.property(validHouseholdArb(['m-a']), dateArb, (d, t) => {
        const r = value(loadHouseholdContext(d, IDS, t));
        expect(validateHouseholdContext(r, IDS)).toEqual({ ok: true, errors: [] });
      }),
      runs,
    );
    fc.assert(
      fc.property(validHouseholdArb(IDS), dateArb, (d, t) => {
        const r = value(loadHouseholdContext(d, ['m-a'], t));
        expect(validateHouseholdContext(r, ['m-a'])).toEqual({ ok: true, errors: [] });
      }),
      runs,
    );
  });

  it('sanitizes then prunes', () => {
    fc.assert(
      fc.property(validHouseholdArb(IDS), dateArb, (d, t) => {
        const r = value(loadHouseholdContext(d, IDS, t));
        expect(r).toEqual(pruneContext(d, t));
      }),
      runs,
    );
  });

  it('L3 is idempotent on its own output', () => {
    fc.assert(
      fc.property(
        fc.oneof(validHouseholdArb(IDS), validHouseholdArb(['m-a']), fc.constant(null)),
        fc.constantFrom(['m-a'], IDS),
        dateArb,
        (d, ids, t) => {
          const once = value(loadHouseholdContext(d, ids, t));
          expect(loadHouseholdContext(once, ids, t)).toEqual({ ok: true, value: once });
        },
      ),
      runs,
    );
  });

  it('L4 never throws, never mutates, and fails exactly when the doc fails its own pattern', () => {
    fc.assert(
      fc.property(jsonish, fc.constantFrom(['m-a'], IDS), (raw, ids) => {
        const frozen = deepFreeze(raw);
        const r = loadHouseholdContext(frozen, ids, today);
        if (frozen === null) {
          expect(r.ok).toBe(true);
          return;
        }
        const own =
          typeof frozen === 'object' &&
          !Array.isArray(frozen) &&
          typeof (frozen as { pattern?: unknown }).pattern === 'object' &&
          (frozen as { pattern?: unknown }).pattern !== null
            ? Object.keys((frozen as { pattern: object }).pattern)
            : [];
        const valid = validateHouseholdContext(frozen, own).ok;
        expect(r.ok).toBe(valid);
        if (r.ok) expect(validateHouseholdContext(r.value, ids).ok).toBe(true);
        else {
          expect(r.error).toBe('invalid');
          expect(r.issues?.length).toBeGreaterThan(0);
        }
      }),
      runs,
    );
  });

  it('rejects a doc whose pattern is not an object', () => {
    const r = loadHouseholdContext({ ...defaultHouseholdContext(IDS), pattern: [] }, IDS, today);
    expect(r.ok).toBe(false);
  });

  it('adds a new member with the default pattern', () => {
    const d: HouseholdContext = defaultHouseholdContext(['m-a']);
    const r = value(loadHouseholdContext(d, IDS, today));
    expect(r.pattern['m-b']).toEqual(defaultHouseholdContext(IDS).pattern['m-b']);
  });
});

describe('loadPersonContext (029b AC4)', () => {
  it('L2 null gives the defaults', () => {
    expect(loadPersonContext(null, today)).toEqual({ ok: true, value: defaultPersonContext() });
  });

  it('L3 idempotent, valid output', () => {
    fc.assert(
      fc.property(fc.oneof(validPersonArb, fc.constant(null)), dateArb, (d, t) => {
        const once = value(loadPersonContext(d, t));
        expect(validatePersonContext(once).ok).toBe(true);
        expect(loadPersonContext(once, t)).toEqual({ ok: true, value: once });
      }),
      runs,
    );
  });

  it('L4 never throws and fails exactly when validation fails', () => {
    fc.assert(
      fc.property(fc.oneof(jsonish, validPersonArb), (raw) => {
        const frozen = deepFreeze(raw);
        const r = loadPersonContext(frozen, today);
        expect(r.ok).toBe(frozen === null || validatePersonContext(frozen).ok);
      }),
      runs,
    );
  });

  it('L5 keeps modes that ended at most 14 days ago and drops older ones', () => {
    fc.assert(
      fc.property(validPersonArb, dateArb, (d, t) => {
        const r = value(loadPersonContext(d, t));
        const end = (m: PersonContext['modes'][number]) => (m.kind === 'sick' ? m.to : m.date);
        expect(r.modes).toEqual(d.modes.filter((m) => end(m) >= addDays(t, -14)));
      }),
      runs,
    );
  });
});
