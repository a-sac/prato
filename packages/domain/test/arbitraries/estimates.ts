import fc from 'fast-check';
import { addDays, type IsoDate } from '../../src/dates';
import { ESTIMATE_BOUNDS as B } from '../../src/estimates/bounds';
import {
  DAILY_ACTIVITIES,
  INTENSITIES,
  SESSION_KINDS,
  SEXES,
  type EstimateProfile,
  type Measurement,
  type TrainingSession,
} from '../../src/estimates/types';

export const RUNS = 200;
export const TODAY: IsoDate = '2026-06-01';

/** A value on `step` within [min, max]. */
export const stepped = (min: number, max: number, step: number): fc.Arbitrary<number> =>
  fc
    .integer({ min: Math.round(min / step), max: Math.round(max / step) })
    .map((n) => Math.round(n * step * 10) / 10);

export const weightArb = stepped(B.weightKg.min, B.weightKg.max, B.weightKg.step);
export const bodyFatArb = stepped(B.bodyFatPct.min, B.bodyFatPct.max, B.bodyFatPct.step);
export const waistArb = stepped(B.waistCm.min, B.waistCm.max, B.waistCm.step);
export const heightArb = stepped(B.heightCm.min, B.heightCm.max, B.heightCm.step);
/** Birth years valid on `TODAY` (age = 2026 − y − 0.5 in [18, 100]). */
export const birthYearArb = fc.integer({ min: 1926, max: 2007 });

export const sessionArb: fc.Arbitrary<TrainingSession> = fc.record({
  kind: fc.constantFrom(...SESSION_KINDS),
  minutes: fc.integer({ min: 10, max: 100 }),
  intensity: fc.constantFrom(...INTENSITIES),
});

export const sessionsArb = fc.array(sessionArb, { maxLength: 3 });

export const profileArb: fc.Arbitrary<EstimateProfile> = fc
  .record({
    sex: fc.constantFrom(...SEXES),
    birthYear: birthYearArb,
    heightCm: heightArb,
    dailyActivity: fc.constantFrom(...DAILY_ACTIVITIES),
    trainingDay: sessionsArb,
    dpw: fc.integer({ min: 1, max: 7 }),
  })
  .map(({ dpw, ...p }) => ({ ...p, trainingDaysPerWeek: p.trainingDay.length === 0 ? 0 : dpw }));

/** Up to 6 measurements on distinct days in the 200 days up to `TODAY`, at least one weight. */
export const entriesArb: fc.Arbitrary<Measurement[]> = fc
  .uniqueArray(
    fc.record({
      back: fc.integer({ min: 0, max: 200 }),
      weightKg: weightArb,
      bodyFatPct: fc.option(bodyFatArb, { nil: undefined }),
      waistCm: fc.option(waistArb, { nil: undefined }),
      withWeight: fc.boolean(),
    }),
    { minLength: 1, maxLength: 6, selector: (r) => r.back },
  )
  .map((rs) =>
    rs.map((r, i): Measurement => {
      const m: { -readonly [K in keyof Measurement]: Measurement[K] } = {
        date: addDays(TODAY, -r.back),
      };
      if (i === 0 || r.withWeight || (r.bodyFatPct === undefined && r.waistCm === undefined))
        m.weightKg = r.weightKg;
      if (r.bodyFatPct !== undefined) m.bodyFatPct = r.bodyFatPct;
      if (r.waistCm !== undefined) m.waistCm = r.waistCm;
      return m;
    }),
  );
