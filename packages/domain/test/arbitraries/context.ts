/* eslint-disable @typescript-eslint/no-non-null-assertion -- test indexing of fixed-size fixtures */
import fc from 'fast-check';
import { addDays } from '../../src/dates';
import { defaultHouseholdContext } from '../../src/context/defaults';
import { EQUIPMENT } from '../../src/context/types';
import type { HouseholdOp, PersonOp } from '../../src/context/ops';
import type {
  Attendance,
  CookingRhythm,
  HouseholdContext,
  Meal,
  PersonContext,
  RecurringEvent,
  Weekday,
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

// ---- Valid documents and ops (spec 029a) ----
const idxIds = (prefix: string, n: number) =>
  Array.from({ length: n }, (_, i) => `${prefix}${String(i)}`);
const unique = <T>(items: readonly T[], key: (t: T) => string): T[] => [
  ...new Map(items.map((t) => [key(t), t])).values(),
];
const validEventArb = (memberIds: readonly string[]): fc.Arbitrary<Omit<RecurringEvent, 'id'>> =>
  fc.oneof(
    fc.record({
      label: fc.constant('§Evento'),
      anchor: dateArb,
      every: fc.constantFrom<1 | 2>(1, 2),
      meal: mealArb,
      members: fc.subarray([...memberIds], { minLength: 1 }),
      effect: fc.constant<'out'>('out'),
    }),
    fc.record({
      label: fc.constant('§Evento'),
      anchor: dateArb,
      every: fc.constantFrom<1 | 2>(1, 2),
      meal: mealArb,
      members: fc.subarray([...memberIds], { minLength: 1 }),
      effect: fc.constant<'busy'>('busy'),
      minutes: minutesArb,
    }),
  );
export const validRhythmArb = fc.record({
  kind: fc.constantFrom('everyMeal', 'cookOnceEatTwice', 'everyFewDays', 'batch' as const),
  batchDays: fc
    .uniqueArray(fc.integer({ min: 0, max: 6 }), { minLength: 1, maxLength: 3 })
    .map((d) => d as unknown as CookingRhythm['batchDays']),
  fridgeDays: fc.integer({ min: 1, max: 4 }),
  useFreezer: fc.constant(false),
});

export const validHouseholdArb = (
  memberIds: readonly string[],
  opts: { nearCaps?: boolean } = {},
): fc.Arbitrary<HouseholdContext> =>
  fc
    .record({
      h: householdArb(memberIds),
      equipment: fc.subarray([...EQUIPMENT]),
      rhythm: validRhythmArb,
      events: fc.array(validEventArb(memberIds), { maxLength: 4 }),
      near: opts.nearCaps ? fc.boolean() : fc.constant(false),
      cooks: fc.constantFrom('either', ...memberIds),
    })
    .map(({ h, equipment, rhythm, events, near, cooks }) => {
      let attendance = unique(
        h.attendance.filter((a) => memberIds.includes(a.memberId)),
        (a) => JSON.stringify([a.memberId, a.date, a.meal]),
      ).map((a) =>
        a.meal === 'dinner' && a.value === 'lunchbox' ? { ...a, value: 'home' as const } : a,
      );
      let busy = unique(
        h.busy.filter((b) => memberIds.includes(b.memberId)),
        (b) => `${b.memberId}|${b.date}`,
      );
      let evs = events.map((e, i) => ({ ...e, id: `ev${String(i)}` }));
      let modes = h.modes.map((m, i) => ({ ...m, id: `mo${String(i)}` }));
      if (near) {
        const m = memberIds[0] ?? 'm-a';
        attendance = Array.from({ length: 400 }, (_, i) => ({
          memberId: m,
          date: addDays('2027-02-20', Math.floor(i / 2)),
          meal: i % 2 === 0 ? ('lunch' as const) : ('dinner' as const),
          value: 'out' as const,
        }));
        busy = Array.from({ length: 200 }, (_, i) => ({
          memberId: m,
          date: addDays('2028-02-20', i),
          minutes: 5,
        }));
        evs = idxIds('ev', 30).map((id) => ({
          id,
          label: '§Evento',
          anchor: '2028-02-29',
          every: 1 as const,
          meal: 'lunch' as const,
          members: [m],
          effect: 'out' as const,
        }));
        modes = idxIds('mo', 20).map((id) => ({
          id,
          kind: 'away' as const,
          from: '2028-02-29',
          to: '2028-03-01',
        }));
      }
      const cooking = h.cooking.map((d) => ({
        lunch: { ...d.lunch, cook: cooks },
        dinner: { ...d.dinner, cook: cooks },
      })) as unknown as HouseholdContext['cooking'];
      const pattern = Object.fromEntries(
        memberIds.map((m) => [
          m,
          (h.pattern[m] as unknown as Record<Meal, Attendance>[]).map((r) => ({
            lunch: r.lunch,
            dinner: r.dinner === 'lunchbox' ? 'home' : r.dinner,
          })),
        ]),
      ) as unknown as HouseholdContext['pattern'];
      return { ...h, equipment, rhythm, cooking, pattern, attendance, busy, modes, events: evs };
    });

export const validPersonArb: fc.Arbitrary<PersonContext> = fc
  .array(
    fc.oneof(
      fc.record({
        kind: fc.constant<'sick'>('sick'),
        from: dateArb,
        len: fc.integer({ min: 0, max: 61 }),
      }),
      fc.record({ kind: fc.constant<'freeMeal'>('freeMeal'), date: dateArb, meal: mealArb }),
    ),
    { maxLength: 8 },
  )
  .map((ms) => ({
    v: 1 as const,
    modes: unique(
      ms.map((m, i) =>
        m.kind === 'sick'
          ? { id: `p${String(i)}`, kind: 'sick' as const, from: m.from, to: addDays(m.from, m.len) }
          : { id: `p${String(i)}`, kind: 'freeMeal' as const, date: m.date, meal: m.meal },
      ),
      (m) => (m.kind === 'freeMeal' ? `${m.date}|${m.meal}` : m.id),
    ),
  }));

const optId = fc.option(
  fc.integer({ min: 0, max: 3 }).map((n) => `x${String(n)}`),
  { nil: undefined },
);
const withId = <T extends object>(o: T, id: string | undefined): T & { id?: string } =>
  id === undefined ? o : { ...o, id };

export const householdOpArb = (memberIds: readonly string[]): fc.Arbitrary<HouseholdOp> => {
  const member = fc.constantFrom(...memberIds);
  const wd = fc.integer({ min: 0, max: 6 }).map((n) => n as Weekday);
  return fc.oneof(
    fc.record({
      op: fc.constant<'setEquipment'>('setEquipment'),
      item: fc.constantFrom(...EQUIPMENT),
      enabled: fc.boolean(),
    }),
    fc.record({ op: fc.constant<'setRhythm'>('setRhythm'), rhythm: validRhythmArb }),
    fc.record({
      op: fc.constant<'setCooking'>('setCooking'),
      weekday: wd,
      meal: mealArb,
      capacity: fc.record({ cook: fc.constantFrom('either', ...memberIds), minutes: minutesArb }),
    }),
    fc
      .record({
        op: fc.constant<'setPattern'>('setPattern'),
        memberId: member,
        weekday: wd,
        meal: mealArb,
        value: attArb,
      })
      .map((o) =>
        o.meal === 'dinner' && o.value === 'lunchbox' ? { ...o, value: 'home' as const } : o,
      ),
    fc
      .record({
        op: fc.constant<'setAttendance'>('setAttendance'),
        memberId: member,
        from: dateArb,
        len: fc.option(fc.integer({ min: 0, max: 4 }), { nil: undefined }),
        meals: fc.constantFrom<Meal[]>(['lunch'], ['dinner'], ['lunch', 'dinner']),
        value: fc.option(attArb, { nil: null }),
      })
      .map(({ len, ...o }) => ({
        ...o,
        ...(len === undefined ? {} : { to: addDays(o.from, len) }),
        value: o.value === 'lunchbox' && o.meals.includes('dinner') ? ('home' as const) : o.value,
      })),
    fc.record({
      op: fc.constant<'setBusy'>('setBusy'),
      memberId: member,
      date: dateArb,
      minutes: fc.option(minutesArb, { nil: null }),
    }),
    fc
      .record({
        id: optId,
        from: dateArb,
        len: fc.integer({ min: 0, max: 20 }),
        kind: fc.constantFrom<'holiday' | 'away'>('holiday', 'away'),
      })
      .map(({ id, from, len, kind }) => ({
        op: 'putMode' as const,
        mode: withId({ kind, from, to: addDays(from, len) }, id),
      })),
    fc.record({ op: fc.constant<'removeMode'>('removeMode'), id: optId.map((i) => i ?? 'x0') }),
    fc
      .record({ id: optId, e: validEventArb(memberIds) })
      .map(({ id, e }) => ({ op: 'putEvent' as const, event: withId(e, id) })),
    fc.record({ op: fc.constant<'removeEvent'>('removeEvent'), id: optId.map((i) => i ?? 'x0') }),
  );
};

export const personOpArb: fc.Arbitrary<PersonOp> = fc.oneof(
  fc
    .record({ id: optId, from: dateArb, len: fc.integer({ min: 0, max: 20 }) })
    .map(({ id, from, len }) => ({
      op: 'putPrivateMode' as const,
      mode: withId({ kind: 'sick' as const, from, to: addDays(from, len) }, id),
    })),
  fc.record({ id: optId, date: dateArb, meal: mealArb }).map(({ id, date, meal }) => ({
    op: 'putPrivateMode' as const,
    mode: withId({ kind: 'freeMeal' as const, date, meal }, id),
  })),
  fc.record({
    op: fc.constant<'removePrivateMode'>('removePrivateMode'),
    id: optId.map((i) => i ?? 'x0'),
  }),
);

/* eslint-enable @typescript-eslint/no-non-null-assertion -- end of fixture indexing */
