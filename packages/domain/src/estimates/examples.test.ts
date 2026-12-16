import { describe, expect, it } from 'vitest';
import { validatePlanRules } from '../plan-rules/validate';
import { dailyTargetsFor } from '../plan-rules/tolerance';
import type { PlanRulesContent } from '../plan-rules/types';
import { cunningham, mifflinStJeor, tenHaafWeijs } from './bmr';
import { bodyFatWiden, estimateTargets, referenceWeight, usableBodyFat } from './estimate';
import { proteinRange } from './protein';
import { reviewSnapshot, reviewStatusFor } from './review';
import type { Estimate, EstimateInput, EstimateProfile, Measurement } from './types';
import { validateEstimateProfile, validateMeasurement } from './validate';

const TODAY = '2026-06-01';
const G1: EstimateProfile = {
  sex: 'male',
  birthYear: 1990,
  heightCm: 180,
  dailyActivity: 'seated',
  trainingDay: [{ kind: 'crossfit', minutes: 60, intensity: 'vigorous' }],
  trainingDaysPerWeek: 4,
};
const W80: Measurement[] = [{ date: '2026-05-30', weightKg: 80 }];

function ok(input: Partial<EstimateInput> = {}): Estimate {
  const r = estimateTargets({ profile: G1, entries: W80, review: null, today: TODAY, ...input });
  if (!r.ok) throw new Error(`${r.error} ${JSON.stringify(r.issues)}`);
  return r.value;
}
const codes = (r: { ok: boolean; issues?: readonly { code: string; path: string }[] }) =>
  r.ok ? [] : (r.issues ?? []).map((i) => `${i.code}@${i.path}`);

describe('AC4 BMR equations (golden G0)', () => {
  it('male, 80 kg, 180 cm, age 35', () => {
    expect(mifflinStJeor('male', 80, 180, 35)).toBeCloseTo(1755.0, 0);
    expect(Math.abs(tenHaafWeijs('male', 80, 180, 35) - 1948.6)).toBeLessThanOrEqual(0.5);
    expect(cunningham(80, 20)).toBeCloseTo(1908.0, 5);
  });
  it('female MSJ uses −161 and ten Haaf drops the male term', () => {
    expect(mifflinStJeor('female', 60, 165, 30)).toBeCloseTo(600 + 1031.25 - 150 - 161, 5);
    expect(tenHaafWeijs('male', 60, 165, 30) - tenHaafWeijs('female', 60, 165, 30)).toBeCloseTo(
      191.027,
      5,
    );
  });
});

describe('AC5–AC7 golden G1', () => {
  const e = ok();
  it('ranges, basis and methods', () => {
    expect(e.basis.ageYears).toBe(35.5);
    expect(e.bmr).toEqual({ min: 1753, max: 1945, methods: ['msj', 'tenHaaf'] });
    expect([e.daily.rest.kcal.min, e.daily.rest.kcal.max]).toEqual([2450, 3020]);
    expect([e.daily.training?.kcal.min, e.daily.training?.kcal.max]).toEqual([2850, 3540]);
    expect([e.daily.rest.proteinG.min, e.daily.rest.proteinG.max]).toEqual([125, 180]);
    expect(e.daily.training?.proteinG).toEqual(e.daily.rest.proteinG);
    expect(e.basis).toMatchObject({
      weightKg: 80,
      weightDate: '2026-05-30',
      bodyFatUsed: null,
      pal: [1.4, 1.55],
    });
    expect(e.basis.proteinGPerKg).toEqual([1.6, 2.2]);
    expect(e.basis.trainingDaysPerWeek).toBe(4);
    expect(e.flags).toEqual(['ageExtrapolated']);
  });
  it('every target is an estimated range with the method label', () => {
    for (const d of [e.daily.rest, e.daily.training])
      for (const t of [d?.kcal, d?.proteinG]) {
        expect(t).toMatchObject({
          source: 'estimated',
          method: 'estimate-v1',
          reviewStatus: 'pending',
        });
        expect(t && t.min < t.max).toBe(true);
      }
  });
  it('fits 020 PlanRules targets (estimateNotRange never fires) and dailyTargetsFor', () => {
    const content: PlanRulesContent = {
      groups: [],
      slots: [],
      rules: [],
      daily: e.daily,
    };
    expect(validatePlanRules(content).ok).toBe(true);
    const rest = ok({ profile: { ...G1, trainingDay: [], trainingDaysPerWeek: 0 } });
    expect(rest.daily.training).toBeUndefined();
    expect(rest.basis.proteinGPerKg).toEqual([0.83, 1.2]);
    const c2: PlanRulesContent = { groups: [], slots: [], rules: [], daily: rest.daily };
    expect(dailyTargetsFor(c2, 'training')).toEqual(rest.daily.rest);
  });
  it('widens a narrow range to ±10 % around the midpoint', () => {
    // A very short light session keeps training close to rest; rest itself: hull 1.40–1.55 is wide enough.
    const e2 = ok({
      profile: { ...G1, dailyActivity: 'onFeet', trainingDay: [], trainingDaysPerWeek: 0 },
    });
    // MSJ only: [1752.5·1.70, 1752.5·1.85] = [2979.25, 3242.1], mid 3110.7 → [2799.6, 3421.8]
    expect([e2.daily.rest.kcal.min, e2.daily.rest.kcal.max]).toEqual([2790, 3430]);
  });
  it('other-only training uses 1.4–2.0 g/kg', () => {
    const e3 = ok({
      profile: { ...G1, trainingDay: [{ kind: 'run', minutes: 30, intensity: 'moderate' }] },
    });
    expect(e3.basis.proteinGPerKg).toEqual([1.4, 2.0]);
  });
});

describe('AC1 measurement validation', () => {
  it.each<[Measurement, string[]]>([
    [{ date: TODAY, weightKg: 80 }, []],
    [{ date: TODAY }, ['emptyMeasurement@']],
    [{ date: TODAY, weightKg: 29.9 }, ['outOfBounds@weightKg']],
    [{ date: TODAY, weightKg: 80.05 }, ['badStep@weightKg']],
    [{ date: TODAY, weightKg: Number.NaN }, ['notFinite@weightKg']],
    [{ date: TODAY, bodyFatPct: 61 }, ['outOfBounds@bodyFatPct']],
    [{ date: TODAY, waistCm: 80.2 }, ['badStep@waistCm']],
    [{ date: '2026-02-30', weightKg: 80 }, ['badDate@date']],
    [{ date: '1999-12-31', weightKg: 80 }, ['badDate@date']],
    [{ date: '2026-06-02', weightKg: 80 }, ['futureDate@date']],
  ])('%j → %j', (m, expected) => {
    expect(codes(validateMeasurement(m, TODAY))).toEqual(expected);
  });
  it('params are numeric only', () => {
    const r = validateMeasurement({ date: TODAY, weightKg: 300 }, TODAY);
    expect(r.ok ? null : r.issues?.[0]?.params).toEqual({ min: 30, max: 250 });
  });
});

describe('AC2 profile validation', () => {
  const bad = (p: Partial<EstimateProfile>) =>
    codes(validateEstimateProfile({ ...G1, ...p }, TODAY));
  it('accepts G1', () => {
    expect(bad({})).toEqual([]);
  });
  it('rejects minors and > 100', () => {
    expect(bad({ birthYear: 2008 })).toEqual(['outOfBounds@birthYear']);
    expect(bad({ birthYear: 2007 })).toEqual([]);
    expect(bad({ birthYear: 1925 })).toEqual(['outOfBounds@birthYear']);
    expect(bad({ birthYear: 1990.5 })).toEqual(['badStep@birthYear']);
    expect(bad({ birthYear: Number.NaN })).toEqual(['notFinite@birthYear']);
  });
  it('checks enums, height and sessions', () => {
    expect(bad({ sex: 'x' as never })).toEqual(['outOfBounds@sex']);
    expect(bad({ dailyActivity: 'x' as never })).toEqual(['outOfBounds@dailyActivity']);
    expect(bad({ heightCm: 180.2 })).toEqual(['badStep@heightCm']);
    expect(bad({ heightCm: 119.5 })).toEqual(['outOfBounds@heightCm']);
    const s = { kind: 'run', minutes: 60, intensity: 'moderate' } as const;
    expect(bad({ trainingDay: [s, s, s, s] })).toEqual(['tooMany@trainingDay']);
    expect(
      bad({
        trainingDay: [
          { ...s, minutes: 200 },
          { ...s, minutes: 200 },
        ],
      }),
    ).toEqual(['outOfBounds@trainingDay']);
    expect(bad({ trainingDay: [{ ...s, minutes: 9 }] })).toEqual([
      'outOfBounds@trainingDay.0.minutes',
    ]);
    expect(bad({ trainingDay: [{ ...s, minutes: 30.5 }] })).toEqual([
      'badStep@trainingDay.0.minutes',
    ]);
    // Near-integers are not integers (smallint columns, review key).
    expect(bad({ trainingDay: [{ ...s, minutes: 60.0000001 }] })).toEqual([
      'badStep@trainingDay.0.minutes',
    ]);
    expect(bad({ trainingDaysPerWeek: 4.0000001 })).toEqual(['badStep@trainingDaysPerWeek']);
    expect(bad({ trainingDay: [{ ...s, minutes: Number.NaN }] })).toEqual([
      'notFinite@trainingDay.0.minutes',
    ]);
    expect(
      bad({ trainingDay: [{ ...s, kind: 'yoga' as never, intensity: 'x' as never }] }),
    ).toEqual(['outOfBounds@trainingDay.0.kind', 'outOfBounds@trainingDay.0.intensity']);
    expect(bad({ trainingDay: 'x' as never })).toEqual(['outOfBounds@trainingDay']);
  });
  it('trainingDaysPerWeek is 0 iff no sessions', () => {
    expect(bad({ trainingDaysPerWeek: 0 })).toEqual(['inconsistent@trainingDaysPerWeek']);
    expect(bad({ trainingDay: [], trainingDaysPerWeek: 3 })).toEqual([
      'inconsistent@trainingDaysPerWeek',
    ]);
    expect(bad({ trainingDaysPerWeek: 8 })).toEqual(['outOfBounds@trainingDaysPerWeek']);
  });
});

describe('null values count as absent (review fix)', () => {
  const nul = (m: object) => m as Measurement;
  it('a null weight is not averaged into the reference weight', () => {
    const e = ok({
      entries: [
        { date: TODAY, weightKg: 80 },
        nul({ date: '2026-05-31', weightKg: null, waistCm: 90 }),
        nul({ date: TODAY, weightKg: null, waistCm: 90 }),
      ],
    });
    expect(e.basis.weightKg).toBe(80);
    expect(e).toEqual(ok({ entries: [{ date: TODAY, weightKg: 80 }] }));
  });
  it('a null body fat does not shadow an earlier reading or run Cunningham at 0 %', () => {
    const e = ok({
      entries: [
        nul({ date: TODAY, weightKg: 80, bodyFatPct: null }),
        { date: '2026-05-30', weightKg: 80, bodyFatPct: 20 },
      ],
    });
    expect(e.basis.bodyFatUsed).toEqual({ pct: 20, date: '2026-05-30', ageDays: 2 });
    expect(
      usableBodyFat([nul({ date: TODAY, weightKg: 80, bodyFatPct: null })], {
        weightKg: 80,
        date: TODAY,
      }),
    ).toEqual({ used: null, present: false });
  });
  it('a body-fat reading next to a null weight uses the nearest real weighing', () => {
    const ref = { weightKg: 80, date: TODAY };
    expect(
      usableBodyFat(
        [
          nul({ date: '2026-05-01', bodyFatPct: 20, weightKg: null }),
          { date: '2026-05-03', weightKg: 85 },
        ],
        ref,
      ).used,
    ).toBeNull();
  });
  it('the validator drops null keys from its value', () => {
    const r = validateMeasurement({ date: TODAY, weightKg: null, bodyFatPct: 20 }, TODAY);
    expect(r).toEqual({ ok: true, value: { date: TODAY, bodyFatPct: 20 } });
    expect(codes(validateMeasurement({ date: TODAY, weightKg: null }, TODAY))).toEqual([
      'emptyMeasurement@',
    ]);
  });
});

describe('validators take untrusted input (review fix)', () => {
  it.each<[unknown, string[]]>([
    [null, ['badShape@']],
    ['x', ['badShape@']],
    [[], ['badShape@']],
    [{ ...G1, trainingDay: [null] }, ['badShape@trainingDay.0']],
    [{ ...G1, trainingDay: ['run'] }, ['badShape@trainingDay.0']],
    [{ ...G1, trainingDay: new Array<unknown>(1) }, ['badShape@trainingDay.0']],
  ])('profile %j → %j', (pr, expected) => {
    expect(() => validateEstimateProfile(pr, TODAY)).not.toThrow();
    expect(codes(validateEstimateProfile(pr, TODAY))).toEqual(expected);
  });
  it.each<[unknown, string[]]>([
    [null, ['badShape@']],
    [42, ['badShape@']],
    [{ date: 20260601, weightKg: 80 }, ['badDate@date']],
  ])('measurement %j → %j', (m, expected) => {
    expect(codes(validateMeasurement(m, TODAY))).toEqual(expected);
  });
  it('estimateTargets reports bad entries instead of throwing', () => {
    const r = estimateTargets({
      profile: G1,
      entries: [null, 'x'] as unknown as Measurement[],
      review: null,
      today: TODAY,
    });
    expect(codes(r)).toEqual(['badShape@entries.0', 'badShape@entries.1']);
  });
  it('validated values carry only the spec’d keys', () => {
    const m = validateMeasurement(
      { date: TODAY, weightKg: 80, note: 'free text', personId: 'p' },
      TODAY,
    );
    expect(m.ok && Object.keys(m.value).sort()).toEqual(['date', 'weightKg']);
    const pr = validateEstimateProfile(
      {
        ...G1,
        name: 'x',
        trainingDay: [{ kind: 'run', minutes: 30, intensity: 'moderate', note: 'free text' }],
      },
      TODAY,
    );
    if (!pr.ok) throw new Error('expected ok');
    expect(Object.keys(pr.value).sort()).toEqual([
      'birthYear',
      'dailyActivity',
      'heightCm',
      'sex',
      'trainingDay',
      'trainingDaysPerWeek',
    ]);
    expect(pr.value.trainingDay).toEqual([{ kind: 'run', minutes: 30, intensity: 'moderate' }]);
  });
});

describe('AC6 protein rounding is tight at round weights (review fix)', () => {
  it.each<[readonly [number, number], number, [number, number]]>([
    [[1.6, 2.2], 50, [80, 110]],
    [[1.6, 2.2], 100, [160, 220]],
    [[1.6, 2.2], 175, [280, 385]],
    [[1.4, 2.0], 175, [245, 350]],
    [[1.6, 2.2], 200, [320, 440]],
    [[1.6, 2.2], 225, [360, 495]],
  ])('%j g/kg × %d kg → %j', (g, kg, expected) => {
    expect(proteinRange(g, kg)).toEqual(expected);
  });
});

describe('AC3 inputs', () => {
  it('reference weight is the mean of the 7 days ending at the latest weighing', () => {
    expect(
      referenceWeight([
        { date: '2026-05-20', weightKg: 90 },
        { date: '2026-05-25', weightKg: 80 },
        { date: '2026-05-31', weightKg: 81 },
        { date: '2026-06-01', bodyFatPct: 20 },
      ]),
    ).toEqual({ weightKg: 80.5, date: '2026-05-31' });
    expect(referenceWeight([{ date: TODAY, waistCm: 80 }])).toBeNull();
  });
  it('age is year(today) − birthYear − 0.5', () => {
    expect(ok({ today: '2026-12-31' }).basis.ageYears).toBe(35.5);
  });
});

describe('body fat recency (ADR-038: 90 days, 3 kg, widening after 30)', () => {
  const ref = { weightKg: 80, date: TODAY };
  const bf = (back: string, pct = 20, weightKg?: number): Measurement =>
    weightKg === undefined
      ? { date: back, bodyFatPct: pct }
      : { date: back, bodyFatPct: pct, weightKg };
  it('uses a recent reading and adds Cunningham', () => {
    const e = ok({ entries: [{ date: TODAY, weightKg: 80, bodyFatPct: 20 }] });
    expect(e.bmr.methods).toEqual(['msj', 'tenHaaf', 'cunningham']);
    expect(e.basis.bodyFatUsed).toEqual({ pct: 20, date: TODAY, ageDays: 0 });
    expect(e.flags).not.toContain('bodyFatWidened');
  });
  it('90 days is usable, 91 is ignored (bodyFatIgnored)', () => {
    expect(usableBodyFat([bf('2026-03-03', 20, 80)], ref).used?.ageDays).toBe(90);
    const e = ok({
      entries: [{ date: TODAY, weightKg: 80 }, bf('2026-03-02', 20, 80)],
      today: TODAY,
    });
    expect(e.basis.bodyFatUsed).toBeNull();
    expect(e.flags).toContain('bodyFatIgnored');
    expect(e.bmr.methods).not.toContain('cunningham');
  });
  it('a weight change above 3 kg since the reading makes it stale', () => {
    expect(usableBodyFat([bf('2026-05-01', 20, 83)], ref).used).not.toBeNull();
    expect(usableBodyFat([bf('2026-05-01', 20, 83.1)], ref)).toEqual({ used: null, present: true });
    // without a weight on the same day, the nearest weighing is used
    expect(
      usableBodyFat([bf('2026-05-01'), { date: '2026-05-03', weightKg: 85 }], ref).used,
    ).toBeNull();
    expect(
      usableBodyFat([bf('2026-05-01'), { date: '2026-05-03', weightKg: 79 }], ref).used?.pct,
    ).toBe(20);
    expect(usableBodyFat([], ref)).toEqual({ used: null, present: false });
    // equidistant weighings: the earlier one wins
    const tie = [
      bf('2026-05-10'),
      { date: '2026-05-12', weightKg: 79 },
      { date: '2026-05-08', weightKg: 90 },
    ];
    expect(usableBodyFat(tie, ref).used).toBeNull();
    expect(usableBodyFat([tie[0], tie[2], tie[1]] as Measurement[], ref).used).toBeNull();
  });
  it('older readings widen progressively, never narrow', () => {
    expect(bodyFatWiden(30)).toBe(0);
    expect(bodyFatWiden(60)).toBeCloseTo(0.025, 10);
    expect(bodyFatWiden(90)).toBeCloseTo(0.05, 10);
    const fresh = ok({ entries: [{ date: TODAY, weightKg: 80, bodyFatPct: 20 }] });
    const old = ok({ entries: [{ date: TODAY, weightKg: 80 }, bf('2026-04-02', 20, 80)] });
    expect(old.basis.bodyFatUsed?.ageDays).toBe(60);
    expect(old.flags).toContain('bodyFatWidened');
    expect(old.daily.rest.kcal.min).toBeLessThanOrEqual(fresh.daily.rest.kcal.min);
    expect(old.daily.rest.kcal.max).toBeGreaterThan(fresh.daily.rest.kcal.max);
  });
  it('a reading dated after the reference weight counts as 0 days old', () => {
    expect(
      usableBodyFat([bf(TODAY, 20, 80)], { weightKg: 80, date: '2026-05-30' }).used?.ageDays,
    ).toBe(0);
  });
});

describe('AC7 errors', () => {
  it('needsInput with missing issues', () => {
    const r = estimateTargets({
      profile: null,
      entries: [{ date: TODAY, waistCm: 80 }],
      review: null,
      today: TODAY,
    });
    expect(r.ok ? null : r.error).toBe('needsInput');
    expect(codes(r)).toEqual(['missing@profile', 'missing@weight']);
    expect(
      codes(estimateTargets({ profile: G1, entries: [], review: null, today: TODAY })),
    ).toEqual(['missing@weight']);
    expect(
      codes(estimateTargets({ profile: undefined, entries: W80, review: null, today: TODAY })),
    ).toEqual(['missing@profile']);
  });
  it('invalid with prefixed paths', () => {
    const r = estimateTargets({
      profile: { ...G1, birthYear: 2015 },
      entries: [{ date: TODAY }],
      review: null,
      today: TODAY,
    });
    expect(r.ok ? null : r.error).toBe('invalid');
    expect(codes(r)).toEqual(['outOfBounds@profile.birthYear', 'emptyMeasurement@entries.0']);
  });
  it('unavailable at 250 kg × 2.2 g/kg, never clamped', () => {
    const r = estimateTargets({
      profile: G1,
      entries: [{ date: TODAY, weightKg: 250 }],
      review: null,
      today: TODAY,
    });
    expect(r.ok ? null : r.error).toBe('unavailable');
    expect(codes(r)).toContain('outOfBounds@daily.rest.proteinG');
  });
  it('unavailable below the 800 kcal plan floor', () => {
    const tiny: EstimateProfile = {
      sex: 'female',
      birthYear: 1926,
      heightCm: 120,
      dailyActivity: 'seated',
      trainingDay: [],
      trainingDaysPerWeek: 0,
    };
    const r = estimateTargets({
      profile: tiny,
      entries: [{ date: TODAY, weightKg: 30 }],
      review: null,
      today: TODAY,
    });
    expect(codes(r)).toEqual(['outOfBounds@daily.rest.kcal']);
  });
});

describe('AC8 flags', () => {
  it('staleWeight above 60 days', () => {
    expect(ok({ entries: [{ date: '2026-04-02', weightKg: 80 }] }).flags).not.toContain(
      'staleWeight',
    );
    expect(ok({ entries: [{ date: '2026-04-01', weightKg: 80 }] }).flags).toContain('staleWeight');
  });
  it('methodsDisagree when the BMR spread exceeds 20 % of the mean', () => {
    const e = ok({
      entries: [{ date: TODAY, weightKg: 120, bodyFatPct: 3 }],
      profile: { ...G1, heightCm: 150, trainingDay: [], trainingDaysPerWeek: 0 },
    });
    expect(e.flags).toContain('methodsDisagree');
  });
  it('no ageExtrapolated at 35 or without training', () => {
    expect(ok({ profile: { ...G1, birthYear: 1991 } }).flags).not.toContain('ageExtrapolated');
    expect(ok({ profile: { ...G1, trainingDay: [], trainingDaysPerWeek: 0 } }).flags).toEqual([]);
  });
});

describe('AC9 review status', () => {
  const e = ok({ entries: [{ date: TODAY, weightKg: 80, bodyFatPct: 20 }] });
  const snap = reviewSnapshot(e);
  it('snapshot and key', () => {
    expect(snap).toEqual({
      key: 'estimate-v1|male|1990|180|seated|4|crossfit:60:vigorous',
      weightKg: 80,
      bodyFatPct: 20,
    });
  });
  it('confirmed when the stored review matches; kept within 2 kg / 2 points', () => {
    const r = ok({ entries: [{ date: TODAY, weightKg: 82, bodyFatPct: 22 }], review: snap });
    expect(r.daily.rest.kcal.reviewStatus).toBe('confirmedByDietitian');
    expect(r.daily.training?.proteinG.reviewStatus).toBe('confirmedByDietitian');
  });
  it('reset by a larger weight change, a profile change or a body-fat use change', () => {
    expect(
      ok({ entries: [{ date: TODAY, weightKg: 82.1, bodyFatPct: 20 }], review: snap }).daily.rest
        .kcal.reviewStatus,
    ).toBe('pending');
    expect(
      ok({
        entries: [{ date: TODAY, weightKg: 80, bodyFatPct: 20 }],
        review: snap,
        profile: { ...G1, heightCm: 180.5 },
      }).daily.rest.kcal.reviewStatus,
    ).toBe('pending');
    expect(
      ok({ entries: [{ date: TODAY, weightKg: 80 }], review: snap }).daily.rest.kcal.reviewStatus,
    ).toBe('pending');
    expect(reviewSnapshot(ok()).bodyFatPct).toBeNull();
    expect(reviewStatusFor({ ...snap, bodyFatPct: null }, { ...snap, bodyFatPct: null })).toBe(
      'confirmedByDietitian',
    );
    expect(reviewStatusFor(snap, { ...snap, bodyFatPct: 22.5 })).toBe('pending');
    expect(reviewStatusFor(snap, { ...snap, weightKg: Number.NaN })).toBe('pending');
    expect(reviewStatusFor(snap, undefined)).toBe('pending');
  });
});

describe('malformed today fails closed (review fix)', () => {
  it.each(['x', '26-06-01', '01/06/2026', '2026-02-30', ''])('today %j', (today) => {
    expect(codes(validateEstimateProfile({ ...G1, birthYear: 2020 }, today))).toEqual([
      'badDate@today',
    ]);
    expect(codes(validateMeasurement({ date: TODAY, weightKg: 80 }, today))).toEqual([
      'badDate@today',
    ]);
    const r = estimateTargets({ profile: G1, entries: W80, review: null, today });
    expect(r.ok ? null : r.error).toBe('invalid');
    expect(codes(r)).toEqual(['badDate@today']);
  });
});

describe('untrusted shapes reach every branch (review fix)', () => {
  it('entries that are not an array', () => {
    const r = estimateTargets({ profile: G1, entries: 'x' as never, review: null, today: TODAY });
    expect(r.ok ? null : r.error).toBe('invalid');
    expect(codes(r)).toEqual(['badShape@entries']);
  });
  it('non-numeric session minutes count as 0 toward the daily total', () => {
    const s = { kind: 'run', intensity: 'moderate' };
    expect(
      codes(
        validateEstimateProfile(
          {
            ...G1,
            trainingDay: [
              { ...s, minutes: '60' },
              { ...s, minutes: 60 },
            ],
          },
          TODAY,
        ),
      ),
    ).toEqual(['notFinite@trainingDay.0.minutes']);
  });
});
