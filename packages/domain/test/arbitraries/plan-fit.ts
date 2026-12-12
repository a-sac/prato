import fc from 'fast-check';
import { addDays, type IsoDate } from '../../src/dates';
import type { LoggedWeek, Observation, PlanFitEstimate, Range } from '../../src/plan-fit';
import { SLOT_ORDER, type SlotKind } from '../../src/plan-rules/types';

export const RUNS = 200;

/** Narrows a value the test knows is present (no `!` in this repo). */
export function must<T>(x: T | null | undefined): T {
  if (x === null || x === undefined) throw new Error('missing value');
  return x;
}
/** A Monday. */
export const START: IsoDate = '2027-01-04';

export interface ObsSpec {
  readonly at: IsoDate;
  readonly version?: number;
  readonly plan?: {
    training: [number | null, number | null];
    rest: [number | null, number | null];
  };
  readonly est?: { training: [Range, Range]; rest: [Range, Range] } | null;
  readonly days?: number;
  readonly minutes?: number;
  readonly slots?: readonly SlotKind[];
}

/** Synthetic fixture: plan 2,000/2,200 kcal rest/training; estimate 2,500–2,900 / 2,800–3,200. */
export const PLAN_DEFAULT = {
  training: [2200, 130] as [number, number],
  rest: [2000, 120] as [number, number],
};
export const EST_DEFAULT = {
  training: [
    [2800, 3200],
    [130, 180],
  ] as [Range, Range],
  rest: [
    [2500, 2900],
    [120, 160],
  ] as [Range, Range],
};

export function estimateOf(est: {
  training: [Range, Range];
  rest: [Range, Range];
}): PlanFitEstimate {
  return {
    training: { kcal: est.training[0], proteinG: est.training[1] },
    rest: { kcal: est.rest[0], proteinG: est.rest[1] },
    method: { energy: 'mifflinStJeor', activityFactor: [1.55, 1.7], proteinGPerKg: [1.6, 2.2] },
  };
}

/** A synthetic observation built directly (as `observe` would store it). */
export function obs(s: ObsSpec): Observation {
  const plan = s.plan ?? PLAN_DEFAULT;
  const est = s.est === undefined ? EST_DEFAULT : s.est;
  return {
    at: s.at,
    plan: {
      version: s.version ?? 1,
      effectiveFrom: '2026-12-01',
      sources: { kcal: 'dietitian', proteinG: 'dietitian' },
      slots: s.slots ?? ['breakfast', 'lunch', 'dinner'],
      training: { kcal: plan.training[0], proteinG: plan.training[1] },
      rest: { kcal: plan.rest[0], proteinG: plan.rest[1] },
    },
    estimate: est ? estimateOf(est) : null,
    training: { daysPerWeek: s.days ?? 4, minutesPerWeek: s.minutes ?? 240, source: 'routine' },
  };
}

/** A rest-only observation with an exact energy gap of `(lo − plan) / lo`. */
export function restObs(
  at: IsoDate,
  planKcal: number | null,
  estLo: number,
  version = 1,
): Observation {
  return obs({
    at,
    version,
    days: 0,
    plan: { training: [planKcal, 100], rest: [planKcal, 100] },
    est: {
      training: [
        [estLo, estLo + 400],
        [80, 120],
      ],
      rest: [
        [estLo, estLo + 400],
        [80, 120],
      ],
    },
  });
}

const EST_LO = 2000;
/** Plan values giving gaps of 0 % (clear), 7.5 % (band), 12.5 % (above), plus `null`. */
const planKcalArb = fc.constantFrom<number | null>(2000, 1850, 1750, 1500, 2400, null);

/**
 * Timelines of ≤ 20 observations over ≤ 200 days, with mixed versions and `null`s. Protein is
 * drawn independently so the two kinds diverge.
 */
export const timelineArb: fc.Arbitrary<Observation[]> = fc
  .array(
    fc.record({
      gap: fc.integer({ min: 1, max: 30 }),
      version: fc.constantFrom(1, 1, 1, 2, 3),
      kcal: planKcalArb,
      protein: fc.constantFrom<number | null>(100, 92, 85, 70, null),
      days: fc.integer({ min: 0, max: 7 }),
      noEstimate: fc.integer({ min: 0, max: 9 }).map((n) => n === 0),
      slots: fc.subarray(['breakfast', 'lunch', 'dinner', 'supper'] as SlotKind[], {
        minLength: 1,
      }),
    }),
    { minLength: 1, maxLength: 20 },
  )
  .map((xs) => {
    let at = START;
    return xs.map((x, i) => {
      if (i > 0) at = addDays(at, x.gap);
      const o = obs({
        at,
        version: x.version,
        days: x.days,
        slots: SLOT_ORDER.filter((k) => x.slots.includes(k)),
        plan: { training: [x.kcal, x.protein], rest: [x.kcal, x.protein] },
        est: x.noEstimate
          ? null
          : {
              training: [
                [EST_LO, EST_LO + 400],
                [100, 140],
              ],
              rest: [
                [EST_LO, EST_LO + 400],
                [100, 140],
              ],
            },
      });
      return o;
    });
  });

const LOGGED_SLOTS: readonly SlotKind[] = ['breakfast', 'lunch', 'dinner'];

/**
 * Dense logged weeks for the first `weeks + 1` Mondays from START and three slots, with gaps,
 * thin weeks and the odd duplicate.
 */
export const loggedArb = (weeks: number): fc.Arbitrary<LoggedWeek[]> =>
  fc
    .array(
      fc.option(
        fc.record({
          logged: fc.constantFrom(3, 4, 5, 7),
          skippedFrac: fc.constantFrom(0, 0.2, 0.5, 0.7, 1, 1, 1),
          dup: fc.integer({ min: 0, max: 19 }).map((n) => n === 0),
        }),
        { freq: 6 },
      ),
      {
        minLength: (weeks + 1) * LOGGED_SLOTS.length,
        maxLength: (weeks + 1) * LOGGED_SLOTS.length,
      },
    )
    .map((xs) =>
      xs.flatMap((x, i) => {
        if (!x) return [];
        const w: LoggedWeek = {
          weekStart: addDays(START, 7 * Math.floor(i / LOGGED_SLOTS.length)),
          slot: must(LOGGED_SLOTS[i % LOGGED_SLOTS.length]),
          logged: x.logged,
          skipped: Math.round(x.logged * x.skippedFrac),
        };
        return x.dup ? [w, { ...w, skipped: 0 }] : [w];
      }),
    );

export { deepFreeze } from './plan-rules';
