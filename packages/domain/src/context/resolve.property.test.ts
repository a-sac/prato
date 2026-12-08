/* eslint-disable @typescript-eslint/no-non-null-assertion -- test indexing of fixed-size fixtures */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { addDays, daysBetween, weekdayOf } from '../dates';
import { dateArb, householdArb, memberIdsArb, personArb } from '../../test/arbitraries/context';
import { defaultHouseholdContext } from './defaults';
import { diffWeeks } from './diff';
import { nextOccurrence, occursOn, resolveWeek } from './resolve';
import type { HouseholdContext, Meal, RecurringEvent } from './types';

const runs = { numRuns: 250, seed: 4242 };
const scenario = memberIdsArb.chain((ids) =>
  fc.record({ ids: fc.constant(ids), h: householdArb(ids), start: dateArb, p: personArb }),
);
const M: Meal[] = ['lunch', 'dinner'];

/** Independent oracle: min(capacity, lowest busy entry or busy event) for a member. */
function availOf(h: HouseholdContext, date: string, k: Meal, capMinutes: number, m: string) {
  let a = capMinutes;
  for (const b of h.busy) if (b.memberId === m && b.date === date) a = Math.min(a, b.minutes);
  for (const e of h.events) {
    const n = daysBetween(e.anchor, date);
    if (
      e.effect === 'busy' &&
      e.meal === k &&
      e.members.includes(m) &&
      n >= 0 &&
      n % (7 * e.every) === 0 &&
      (!e.until || date <= e.until)
    )
      a = Math.min(a, e.minutes ?? 0);
  }
  return a;
}

function deepFreeze<T>(o: T): T {
  if (o && typeof o === 'object') {
    for (const v of Object.values(o)) deepFreeze(v);
    Object.freeze(o);
  }
  return o;
}

describe('resolveWeek properties', () => {
  it('R1 shape and partition', () => {
    fc.assert(
      fc.property(scenario, ({ ids, h, start }) => {
        const w = resolveWeek({ household: h, memberIds: ids, start });
        expect(w.days.map((d) => d.date)).toEqual(
          [0, 1, 2, 3, 4, 5, 6].map((i) => addDays(start, i)),
        );
        for (const d of w.days) {
          expect(d.weekday).toBe(weekdayOf(d.date));
          for (const k of M) {
            const c = d.meals[k];
            expect(Object.keys(c.attendance)).toEqual([...ids]);
            expect(ids.filter((m) => c.attendance[m]!.value === 'home')).toEqual(c.diners);
            expect(ids.filter((m) => c.attendance[m]!.value === 'lunchbox')).toEqual(c.lunchboxes);
            expect(ids.filter((m) => c.attendance[m]!.value === 'out')).toEqual(c.out);
            expect(c.diners.length + c.lunchboxes.length + c.out.length).toBe(ids.length);
            if (k === 'dinner') expect(c.lunchboxes).toEqual([]);
            expect(c.quick).toBe(c.diners.length > 0 && c.minutes <= 20);
          }
        }
      }),
      runs,
    );
  });

  it('R2 privacy: days independent of own', () => {
    fc.assert(
      fc.property(scenario, ({ ids, h, start, p }) => {
        const base = resolveWeek({ household: h, memberIds: ids, start });
        expect(base.own).toBeNull();
        for (const viewerId of ids) {
          const w = resolveWeek({
            household: h,
            memberIds: ids,
            start,
            own: { viewerId, context: p },
          });
          expect(w.days).toEqual(base.days);
          expect(w.own?.viewerId).toBe(viewerId);
          const end = addDays(start, 6);
          for (const d of w.own!.sick) expect(daysBetween(start, d) >= 0 && d <= end).toBe(true);
          expect([...w.own!.sick]).toEqual([...w.own!.sick].sort());
          for (const f of w.own!.freeMeals) expect(f.date >= start && f.date <= end).toBe(true);
        }
      }),
      runs,
    );
  });

  it('R3 precedence', () => {
    fc.assert(
      fc.property(scenario, ({ ids, h, start }) => {
        const w = resolveWeek({ household: h, memberIds: ids, start });
        for (const d of w.days) {
          for (const k of M) {
            for (const m of ids) {
              const a = d.meals[k].attendance[m]!;
              const ov = h.attendance.find(
                (x) => x.memberId === m && x.date === d.date && x.meal === k,
              );
              if (ov) {
                expect(a.source).toBe('override');
                if (!(k === 'dinner' && ov.value === 'lunchbox')) expect(a.value).toBe(ov.value);
              } else if (d.away) {
                expect(a).toEqual({ value: 'out', source: 'away' });
              } else if (d.holiday) {
                expect(a.value === 'lunchbox').toBe(false);
              }
            }
          }
        }
      }),
      runs,
    );
  });

  it('R4 cook and minutes', () => {
    fc.assert(
      fc.property(scenario, ({ ids, h, start }) => {
        const w = resolveWeek({ household: h, memberIds: ids, start });
        for (const d of w.days) {
          for (const k of M) {
            const c = d.meals[k];
            const cap = h.cooking[d.holiday && d.weekday <= 4 ? 5 : d.weekday][k];
            if (c.cook === null) expect(c.minutes).toBe(0);
            else {
              expect(c.diners).toContain(c.cook);
              expect(c.minutes).toBeLessThanOrEqual(cap.minutes);
              expect(c.minutes).toBeGreaterThan(0);
            }
            if (c.diners.length === 0) expect(c.cook).toBeNull();
            const av = (m: string) => availOf(h, d.date, k, cap.minutes, m);
            if (c.cook !== null) {
              expect(c.minutes).toBe(av(c.cook));
              const preferred =
                cap.cook !== 'either' && c.diners.includes(cap.cook) && av(cap.cook) > 0;
              if (preferred) expect(c.cook).toBe(cap.cook);
              else {
                for (const m of c.diners) expect(av(m)).toBeLessThanOrEqual(c.minutes);
                const first = ids.find((m) => c.diners.includes(m) && av(m) === c.minutes);
                expect(c.cook).toBe(first);
              }
            } else {
              for (const m of c.diners) expect(av(m)).toBe(0);
            }
            if (cap.cook !== 'either' && c.diners.includes(cap.cook) && c.cook !== cap.cook) {
              // preferred cook only skipped when they have 0 minutes available
              const busy0 = h.busy.some(
                (b) => b.memberId === cap.cook && b.date === d.date && b.minutes === 0,
              );
              const ev0 = h.events.some(
                (e) =>
                  e.effect === 'busy' &&
                  e.meal === k &&
                  e.members.includes(cap.cook) &&
                  (e.minutes ?? 0) === 0 &&
                  daysBetween(e.anchor, d.date) >= 0 &&
                  daysBetween(e.anchor, d.date) % (7 * e.every) === 0 &&
                  (!e.until || d.date <= e.until),
              );
              expect(cap.minutes === 0 || busy0 || ev0).toBe(true);
            }
          }
        }
      }),
      runs,
    );
  });

  it('R5 monotonicity', () => {
    fc.assert(
      fc.property(
        scenario,
        fc.integer({ min: 0, max: 6 }),
        fc.integer({ min: 0, max: 48 }),
        fc.constantFrom('m-a', 'm-b'),
        mealArbLocal(),
        (s, off, mins, who, meal) => {
          const { ids, h, start } = s;
          const date = addDays(start, off);
          const before = resolveWeek({ household: h, memberIds: ids, start });
          const busyH: HouseholdContext = {
            ...h,
            busy: [...h.busy, { memberId: who, date, minutes: mins * 5 }],
          };
          const after = resolveWeek({ household: busyH, memberIds: ids, start });
          after.days.forEach((d, i) => {
            for (const k of M) {
              const b = before.days[i]!.meals[k];
              const c = d.meals[k];
              const cap = busyH.cooking[d.holiday && d.weekday <= 4 ? 5 : d.weekday][k];
              expect(c.minutes).toBeLessThanOrEqual(cap.minutes);
              // A preferred cook can be swapped out; otherwise minutes never grow.
              if (c.cook === b.cook) expect(c.minutes).toBeLessThanOrEqual(b.minutes);
              for (const m of ids)
                expect(availOf(busyH, d.date, k, cap.minutes, m)).toBeLessThanOrEqual(
                  availOf(h, d.date, k, cap.minutes, m),
                );
            }
          });
          const outH: HouseholdContext = {
            ...h,
            attendance: [{ memberId: who, date, meal, value: 'out' }, ...h.attendance],
          };
          const out = resolveWeek({ household: outH, memberIds: ids, start });
          out.days.forEach((d, i) => {
            for (const k of M) {
              for (const m of d.meals[k].diners)
                expect(before.days[i]!.meals[k].diners).toContain(m);
            }
          });
        },
      ),
      runs,
    );
  });

  it('R6 recurrence vs brute force', () => {
    fc.assert(
      fc.property(
        dateArb,
        fc.constantFrom<1 | 2>(1, 2),
        fc.option(fc.integer({ min: -10, max: 200 }), { nil: undefined }),
        mealArbLocal(),
        fc.integer({ min: -30, max: 120 }),
        (anchor, every, untilOff, meal, probeOff) => {
          const ev: RecurringEvent = {
            id: 'e1',
            label: 'x',
            anchor,
            every,
            meal,
            members: ['m-a'],
            effect: 'out',
            ...(untilOff === undefined ? {} : { until: addDays(anchor, untilOff) }),
          };
          const h = { ...defaultHouseholdContext(['m-a']), events: [ev] };
          const probe = addDays(anchor, probeOff);
          const w = resolveWeek({ household: h, memberIds: ['m-a'], start: probe });
          // brute force: walk day by day
          const expected = new Set<string>();
          for (let i = 0, d = anchor; ; i++, d = addDays(anchor, i)) {
            if (ev.until !== undefined && d > ev.until) break;
            if (d > addDays(probe, 6)) break;
            if (
              weekdayOf(d) === weekdayOf(anchor) &&
              Math.floor(daysBetween(anchor, d) / 7) % every === 0
            )
              expected.add(d);
          }
          for (const d of w.days) {
            const a = d.meals[meal].attendance['m-a']!;
            expect(a.value === 'out' && a.source === 'event').toBe(expected.has(d.date));
            const other = d.meals[meal === 'lunch' ? 'dinner' : 'lunch'].attendance['m-a']!;
            expect(other.source).toBe('pattern');
          }
        },
      ),
      runs,
    );
  });

  it('R7 purity on frozen inputs', () => {
    fc.assert(
      fc.property(scenario, ({ ids, h, start, p }) => {
        const input = deepFreeze({
          household: h,
          memberIds: ids,
          start,
          own: { viewerId: ids[0]!, context: p },
        });
        expect(resolveWeek(input)).toEqual(resolveWeek(input));
      }),
      runs,
    );
  });

  it('D1/D2 diff', () => {
    fc.assert(
      fc.property(scenario, scenario, ({ ids, h, start }, other) => {
        const a = resolveWeek({ household: h, memberIds: ids, start });
        expect(diffWeeks(a, a)).toEqual([]);
        const b = resolveWeek({ household: other.h, memberIds: ids, start });
        const diff = diffWeeks(a, b);
        const fields = (c: (typeof a.days)[0]['meals']['lunch']) => [
          c.diners,
          c.lunchboxes,
          c.cook,
          c.minutes,
          c.quick,
        ];
        const names = ['diners', 'lunchboxes', 'cook', 'minutes', 'quick'];
        let expectedCells = 0;
        a.days.forEach((d, i) => {
          for (const k of M) {
            const fa = fields(d.meals[k]);
            const fb = fields(b.days[i]!.meals[k]);
            const kinds = names.filter((_, j) => JSON.stringify(fa[j]) !== JSON.stringify(fb[j]));
            const hit = diff.find((x) => x.date === d.date && x.meal === k);
            if (kinds.length) {
              expectedCells++;
              expect(hit?.kinds).toEqual(kinds);
            } else expect(hit).toBeUndefined();
          }
        });
        expect(diff.length).toBe(expectedCells);
      }),
      runs,
    );
  });
});

function mealArbLocal() {
  return fc.constantFrom<Meal>('lunch', 'dinner');
}

describe('resolveWeek examples', () => {
  const ids = ['m-a', 'm-b'];
  const base = () => defaultHouseholdContext(ids);
  const set = (
    h: HouseholdContext,
    m: string,
    wd: number,
    meal: Meal,
    v: 'home' | 'out' | 'lunchbox',
  ): HouseholdContext => ({
    ...h,
    pattern: {
      ...h.pattern,
      [m]: h.pattern[m]!.map((p, i) =>
        i === wd ? { ...p, [meal]: v } : p,
      ) as unknown as HouseholdContext['pattern'][string],
    },
  });

  it('lunchbox becomes home on holiday, and never at dinner', () => {
    let h = set(base(), 'm-b', 0, 'lunch', 'lunchbox');
    h = set(h, 'm-b', 0, 'dinner', 'lunchbox');
    const plain = resolveWeek({ household: h, memberIds: ids, start: '2026-11-30' });
    expect(plain.days[0]!.meals.lunch.lunchboxes).toEqual(['m-b']);
    expect(plain.days[0]!.meals.dinner.lunchboxes).toEqual([]);
    const hol = resolveWeek({
      household: {
        ...h,
        modes: [{ id: 'h', kind: 'holiday', from: '2026-11-30', to: '2026-12-02' }],
      },
      memberIds: ids,
      start: '2026-11-30',
    });
    expect(hol.days[0]!.meals.lunch.attendance['m-b']).toEqual({
      value: 'home',
      source: 'holiday',
    });
    expect(hol.days[0]!.holiday).toBe(true);
    // Monday on holiday uses Saturday capacity (60)
    expect(hol.days[0]!.meals.lunch.minutes).toBe(60);
  });

  it('holiday keeps its own Sunday capacity; weekdays use Saturday', () => {
    const b = base();
    const cooking = b.cooking.map((c, i) =>
      i === 6 ? { ...c, lunch: { cook: 'm-b', minutes: 90 } } : c,
    ) as unknown as HouseholdContext['cooking'];
    const hol = resolveWeek({
      household: {
        ...b,
        cooking,
        modes: [{ id: 'h', kind: 'holiday', from: '2026-11-30', to: '2026-12-06' }],
      },
      memberIds: ids,
      start: '2026-11-30',
    });
    const sunday = hol.days[6]!;
    expect(sunday.weekday).toBe(6);
    expect(sunday.holiday).toBe(true);
    expect(sunday.meals.lunch.cook).toBe('m-b');
    expect(sunday.meals.lunch.minutes).toBe(90);
    expect(hol.days[0]!.meals.lunch.minutes).toBe(60);
  });

  it('every-2-weeks event across a year boundary', () => {
    const h: HouseholdContext = {
      ...base(),
      events: [
        {
          id: 'e',
          label: 'Futebol',
          anchor: '2026-12-23',
          every: 2,
          meal: 'dinner',
          members: ['m-a'],
          effect: 'out',
        },
      ],
    };
    const on = resolveWeek({ household: h, memberIds: ids, start: '2027-01-04' });
    expect(on.days[2]!.date).toBe('2027-01-06');
    expect(on.days[2]!.meals.dinner.attendance['m-a']).toEqual({
      value: 'out',
      source: 'event',
      eventId: 'e',
    });
    const off = resolveWeek({ household: h, memberIds: ids, start: '2026-12-28' });
    expect(off.days.some((d) => d.meals.dinner.out.length > 0)).toBe(false);
    const before = resolveWeek({ household: h, memberIds: ids, start: '2026-12-14' });
    expect(before.days.some((d) => d.meals.dinner.out.length > 0)).toBe(false);
  });

  it('both busy at 0 minutes: no cook, quick', () => {
    const h: HouseholdContext = {
      ...base(),
      busy: [
        { memberId: 'm-a', date: '2026-11-30', minutes: 0 },
        { memberId: 'm-b', date: '2026-11-30', minutes: 0 },
      ],
    };
    const c = resolveWeek({ household: h, memberIds: ids, start: '2026-11-30' }).days[0]!.meals
      .lunch;
    expect(c.cook).toBeNull();
    expect(c.minutes).toBe(0);
    expect(c.quick).toBe(true);
  });

  it('ties go in memberIds order; preferred cook wins; away makes nobody dine', () => {
    const h = base();
    const w = resolveWeek({ household: h, memberIds: ids, start: '2026-11-30' });
    expect(w.days[0]!.meals.dinner.cook).toBe('m-a');
    const pref: HouseholdContext = {
      ...h,
      cooking: h.cooking.map((c) => ({
        ...c,
        dinner: { cook: 'm-b', minutes: 30 },
      })) as unknown as HouseholdContext['cooking'],
    };
    expect(
      resolveWeek({ household: pref, memberIds: ids, start: '2026-11-30' }).days[0]!.meals.dinner
        .cook,
    ).toBe('m-b');
    const away = resolveWeek({
      household: { ...h, modes: [{ id: 'a', kind: 'away', from: '2026-11-30', to: '2026-11-30' }] },
      memberIds: ids,
      start: '2026-11-30',
    });
    expect(away.days[0]!.meals.lunch.diners).toEqual([]);
    expect(away.days[0]!.meals.lunch.cook).toBeNull();
    expect(away.days[0]!.meals.lunch.quick).toBe(false);
  });

  it('ignores unknown members and busy events cap minutes', () => {
    const h: HouseholdContext = {
      ...base(),
      attendance: [{ memberId: 'ghost', date: '2026-11-30', meal: 'lunch', value: 'out' }],
      events: [
        {
          id: 'b',
          label: 'Reuniao',
          anchor: '2026-11-30',
          every: 1,
          meal: 'lunch',
          members: ['m-a', 'm-b'],
          effect: 'busy',
          minutes: 15,
        },
      ],
    };
    const c = resolveWeek({ household: h, memberIds: ids, start: '2026-11-30' }).days[0]!.meals
      .lunch;
    expect(Object.keys(c.attendance)).toEqual(ids);
    expect(c.minutes).toBe(15);
    expect(c.quick).toBe(true);
  });

  it('own section is sorted and week-scoped', () => {
    const w = resolveWeek({
      household: base(),
      memberIds: ids,
      start: '2026-11-30',
      own: {
        viewerId: 'm-a',
        context: {
          v: 1,
          modes: [
            { id: 's', kind: 'sick', from: '2026-11-28', to: '2026-12-01' },
            { id: 'f1', kind: 'freeMeal', date: '2026-12-02', meal: 'dinner' },
            { id: 'f2', kind: 'freeMeal', date: '2026-12-02', meal: 'lunch' },
            { id: 'f3', kind: 'freeMeal', date: '2026-12-20', meal: 'lunch' },
          ],
        },
      },
    });
    expect(w.own).toEqual({
      viewerId: 'm-a',
      sick: ['2026-11-30', '2026-12-01'],
      freeMeals: [
        { date: '2026-12-02', meal: 'lunch' },
        { date: '2026-12-02', meal: 'dinner' },
      ],
    });
  });
});
/* eslint-enable @typescript-eslint/no-non-null-assertion -- end of fixture indexing */

describe('resolveWeek preferred cook', () => {
  it('a 0-minute busy entry hands the cook role over and can raise minutes (AC6)', () => {
    const ids = ['m-a', 'm-b'];
    const base = defaultHouseholdContext(ids);
    const cooking = base.cooking.map((day) => ({
      ...day,
      lunch: { cook: 'm-a', minutes: 60 },
    })) as unknown as HouseholdContext['cooking'];
    const start = '2026-03-02';
    const withBusy = (minutes: number): HouseholdContext => ({
      ...base,
      cooking,
      busy: [{ memberId: 'm-a', date: start, minutes }],
    });
    const lunch = (h: HouseholdContext) =>
      resolveWeek({ household: h, memberIds: ids, start }).days[0]?.meals.lunch;
    expect(lunch(withBusy(10))).toMatchObject({ cook: 'm-a', minutes: 10 });
    expect(lunch(withBusy(0))).toMatchObject({ cook: 'm-b', minutes: 60 });
  });
});

describe('occursOn / nextOccurrence', () => {
  const eventArb = fc.record({
    id: fc.constant('e1'),
    label: fc.constant('x'),
    anchor: dateArb,
    every: fc.constantFrom(1 as const, 2 as const),
    meal: fc.constantFrom<Meal>('lunch', 'dinner'),
    members: fc.constant(['m-a']),
    effect: fc.constant('out' as const),
  });
  const model = (e: RecurringEvent, d: string): boolean =>
    daysBetween(e.anchor, d) >= 0 &&
    daysBetween(e.anchor, d) % (7 * e.every) === 0 &&
    (e.until === undefined || d <= e.until);
  const withUntil = (e: RecurringEvent, n: number | null): RecurringEvent =>
    n === null ? e : { ...e, until: addDays(e.anchor, n) };

  it('matches the brute-force model and nextOccurrence is the first occurrence >= from', () => {
    fc.assert(
      fc.property(
        eventArb,
        fc.option(fc.integer({ min: 0, max: 120 }), { nil: null }),
        fc.integer({ min: -20, max: 150 }),
        (base, untilN, offset) => {
          const e = withUntil(base, untilN);
          const from = addDays(e.anchor, offset);
          let first: string | null = null;
          for (let i = 0; i < 400 && first === null; i++) {
            const d = addDays(from, i);
            if (model(e, d)) first = d;
          }
          expect(nextOccurrence(e, from)).toBe(first);
          // consistent with the meal-aware internal rule
          const d = addDays(from, 3);
          expect(occursOn(e, d)).toBe(model(e, d));
        },
      ),
      runs,
    );
  });
});
