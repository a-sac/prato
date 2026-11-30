import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { addDays } from '../dates';
import { validHouseholdArb, validPersonArb, dateArb } from '../../test/arbitraries/context';
import { defaultHouseholdContext } from './defaults';
import { pruneContext, sanitizeHouseholdContext } from './maintain';
import type { HouseholdContext } from './types';
import { validateHouseholdContext, validatePersonContext } from './validate';

const IDS = ['m-a', 'm-b'];
const runs = { numRuns: 200, seed: 2903 };
const today = '2028-03-15';

describe('pruneContext', () => {
  it('M1 boundary: 14 days stays, 15 days goes', () => {
    const d: HouseholdContext = {
      ...defaultHouseholdContext(IDS),
      attendance: [
        { memberId: 'm-a', date: addDays(today, -14), meal: 'lunch', value: 'out' },
        { memberId: 'm-a', date: addDays(today, -15), meal: 'lunch', value: 'out' },
      ],
      busy: [
        { memberId: 'm-a', date: addDays(today, -14), minutes: 5 },
        { memberId: 'm-a', date: addDays(today, -15), minutes: 5 },
      ],
      modes: [
        { id: 'a', kind: 'away', from: '2028-01-01', to: addDays(today, -14) },
        { id: 'b', kind: 'away', from: '2028-01-01', to: addDays(today, -15) },
      ],
      events: [
        {
          id: 'a',
          label: 'x',
          anchor: '2028-01-01',
          every: 1,
          meal: 'lunch',
          members: ['m-a'],
          effect: 'out',
          until: addDays(today, -14),
        },
        {
          id: 'b',
          label: 'x',
          anchor: '2028-01-01',
          every: 1,
          meal: 'lunch',
          members: ['m-a'],
          effect: 'out',
          until: addDays(today, -15),
        },
        {
          id: 'c',
          label: 'x',
          anchor: '2028-01-01',
          every: 1,
          meal: 'lunch',
          members: ['m-a'],
          effect: 'out',
        },
      ],
    };
    const p = pruneContext(d, today);
    expect(p.attendance).toHaveLength(1);
    expect(p.busy).toHaveLength(1);
    expect(p.modes.map((m) => m.id)).toEqual(['a']);
    expect(p.events.map((e) => e.id)).toEqual(['a', 'c']);
    const q = pruneContext(
      {
        v: 1,
        modes: [
          { id: 's', kind: 'sick', from: '2028-01-01', to: addDays(today, -15) },
          { id: 't', kind: 'sick', from: '2028-01-01', to: addDays(today, -14) },
          { id: 'f', kind: 'freeMeal', date: addDays(today, -15), meal: 'lunch' },
          { id: 'g', kind: 'freeMeal', date: addDays(today, -14), meal: 'lunch' },
        ],
      },
      today,
    );
    expect(q.modes.map((m) => m.id)).toEqual(['t', 'g']);
  });
  it('keeps documents valid and is idempotent', () => {
    fc.assert(
      fc.property(
        validHouseholdArb(IDS, { nearCaps: true }),
        validPersonArb,
        dateArb,
        (h, p, t) => {
          const ph = pruneContext(h, t);
          expect(validateHouseholdContext(ph, IDS).ok).toBe(true);
          expect(pruneContext(ph, t)).toEqual(ph);
          const pp = pruneContext(p, t);
          expect(validatePersonContext(pp).ok).toBe(true);
          expect(pruneContext(pp, t)).toEqual(pp);
        },
      ),
      runs,
    );
  });
});

describe('sanitizeHouseholdContext', () => {
  it('M2 validates for the new membership', () => {
    fc.assert(
      fc.property(
        validHouseholdArb(IDS),
        fc.constantFrom(['m-a'], ['m-b'], ['m-a', 'm-b'], ['m-a', 'm-c']),
        (d, ids) => {
          const s = sanitizeHouseholdContext(d, ids);
          expect(validateHouseholdContext(s, ids)).toEqual({ ok: true, errors: [] });
        },
      ),
      runs,
    );
  });
  it('adding then removing a member round-trips the shared fields', () => {
    fc.assert(
      fc.property(validHouseholdArb(['m-a']), (d) => {
        const back = sanitizeHouseholdContext(sanitizeHouseholdContext(d, IDS), ['m-a']);
        expect(back).toEqual(d);
      }),
      runs,
    );
  });
  it('resets cooks, drops events with no members and unknown equipment', () => {
    const d: HouseholdContext = {
      ...defaultHouseholdContext(IDS),
      equipment: ['oven', 'toaster' as 'oven'],
      events: [
        {
          id: 'e',
          label: 'x',
          anchor: '2028-01-01',
          every: 1,
          meal: 'lunch',
          members: ['m-b'],
          effect: 'out',
        },
        {
          id: 'f',
          label: 'x',
          anchor: '2028-01-01',
          every: 1,
          meal: 'lunch',
          members: ['m-a', 'm-b'],
          effect: 'out',
        },
      ],
      cooking: defaultHouseholdContext(IDS).cooking.map((c, i) =>
        i === 0 ? { ...c, lunch: { cook: 'm-b', minutes: 30 } } : c,
      ) as unknown as HouseholdContext['cooking'],
    };
    const s = sanitizeHouseholdContext(d, ['m-a']);
    expect(s.equipment).toEqual(['oven']);
    expect(s.events.map((e) => [e.id, e.members])).toEqual([['f', ['m-a']]]);
    expect(s.cooking[0].lunch.cook).toBe('either');
  });
});
