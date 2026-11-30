/* eslint-disable @typescript-eslint/no-non-null-assertion -- test indexing of fixed-size fixtures */
import fc from 'fast-check';
import { addDays } from '../../src/dates';
import { defaultHouseholdContext } from '../../src/context/defaults';
import type {
  HouseholdContext,
  Meal,
  PersonContext,
  RecurringEvent,
} from '../../src/context/types';

export const IDS = ['m-a', 'm-b'] as const;
export const memberIdsArb = fc.constantFrom<readonly string[]>(['m-a'], ['m-a', 'm-b']);
export const dateArb = fc.integer({ min: 0, max: 1500 }).map((n) => addDays('2027-12-20', n - 400));
export const mealArb = fc.constantFrom<Meal>('lunch', 'dinner');
const minutesArb = fc.integer({ min: 0, max: 48 }).map((n) => n * 5);
const memberArb = fc.constantFrom('m-a', 'm-b');
const attArb = fc.constantFrom('home', 'out', 'lunchbox' as const);

const eventArb: fc.Arbitrary<RecurringEvent> = fc.record({
  id: fc.uuid(),
  label: fc.constant('Evento'),
  anchor: dateArb,
  every: fc.constantFrom<1 | 2>(1, 2),
  meal: mealArb,
  members: fc.subarray([...IDS]),
  effect: fc.constantFrom<'out' | 'busy'>('out', 'busy'),
  minutes: minutesArb,
});

export const householdArb = (memberIds: readonly string[]): fc.Arbitrary<HouseholdContext> =>
  fc
    .record({
      cookMinutes: fc.array(
        fc.record({ cook: fc.constantFrom('either', 'm-a', 'm-b'), minutes: minutesArb }),
        {
          minLength: 7,
          maxLength: 7,
        },
      ),
      attendance: fc.array(
        fc.record({ memberId: memberArb, date: dateArb, meal: mealArb, value: attArb }),
        { maxLength: 15 },
      ),
      busy: fc.array(fc.record({ memberId: memberArb, date: dateArb, minutes: minutesArb }), {
        maxLength: 15,
      }),
      modes: fc.array(
        fc.record({
          id: fc.uuid(),
          kind: fc.constantFrom<'holiday' | 'away'>('holiday', 'away'),
          from: dateArb,
          len: fc.integer({ min: 0, max: 10 }),
        }),
        { maxLength: 4 },
      ),
      events: fc.array(eventArb, { maxLength: 4 }),
      patt: fc.array(attArb, { minLength: 14, maxLength: 14 }),
    })
    .map((r) => {
      const base = defaultHouseholdContext(memberIds);
      const wk = (i: number) => ({ lunch: r.patt[i * 2]!, dinner: r.patt[i * 2 + 1]! });
      return {
        ...base,
        cooking: r.cookMinutes.map((c) => ({
          lunch: c,
          dinner: c,
        })) as unknown as HouseholdContext['cooking'],
        pattern: Object.fromEntries(
          memberIds.map((m) => [m, [0, 1, 2, 3, 4, 5, 6].map(wk)]),
        ) as unknown as HouseholdContext['pattern'],
        attendance: r.attendance,
        busy: r.busy,
        modes: r.modes.map((m) => ({
          id: m.id,
          kind: m.kind,
          from: m.from,
          to: addDays(m.from, m.len),
        })),
        events: r.events,
      };
    });

export const personArb: fc.Arbitrary<PersonContext> = fc.record({
  v: fc.constant<1>(1),
  modes: fc.array(
    fc.oneof(
      fc.record({ id: fc.uuid(), kind: fc.constant<'sick'>('sick'), from: dateArb, to: dateArb }),
      fc.record({
        id: fc.uuid(),
        kind: fc.constant<'freeMeal'>('freeMeal'),
        date: dateArb,
        meal: mealArb,
      }),
    ),
    { maxLength: 6 },
  ),
});
/* eslint-enable @typescript-eslint/no-non-null-assertion -- end of fixture indexing */
