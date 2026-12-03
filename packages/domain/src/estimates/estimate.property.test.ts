import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  bodyFatArb,
  entriesArb,
  profileArb,
  RUNS,
  TODAY,
  weightArb,
} from '../../test/arbitraries/estimates';
import { deepFreeze } from '../../test/arbitraries/plan-rules';
import { cunningham, mifflinStJeor, tenHaafWeijs } from './bmr';
import { PAL } from './bounds';
import { rawEnergyRange, sessionsKcal } from './energy';
import { bodyFatWiden, estimateTargets } from './estimate';
import { reviewSnapshot, reviewStatusFor } from './review';
import type { DayEstimate, Estimate, EstimateInput, EstimateProfile, Measurement } from './types';

const OPTS = { numRuns: RUNS, seed: 25_002 } as const;
const run = (
  profile: EstimateProfile,
  entries: readonly Measurement[],
  review: EstimateInput['review'] = null,
) => estimateTargets({ profile, entries, review, today: TODAY });
const value = (r: ReturnType<typeof run>): Estimate | null => (r.ok ? r.value : null);

/** The highest unrounded BMR of the methods the estimate used. */
function bmrMaxOf(p: EstimateProfile, e: Estimate): number {
  const { weightKg: kg, ageYears: age, bodyFatUsed } = e.basis;
  const v = [mifflinStJeor(p.sex, kg, p.heightCm, age)];
  if (e.bmr.methods.includes('tenHaaf')) v.push(tenHaafWeijs(p.sex, kg, p.heightCm, age));
  if (bodyFatUsed) v.push(cunningham(kg, bodyFatUsed.pct));
  return Math.max(...v);
}
function bmrMinOf(p: EstimateProfile, e: Estimate): number {
  const { weightKg: kg, ageYears: age, bodyFatUsed } = e.basis;
  const v = [mifflinStJeor(p.sex, kg, p.heightCm, age)];
  if (e.bmr.methods.includes('tenHaaf')) v.push(tenHaafWeijs(p.sex, kg, p.heightCm, age));
  if (bodyFatUsed) v.push(cunningham(kg, bodyFatUsed.pct));
  return Math.min(...v);
}
const days = (e: Estimate) => [e.daily.rest, ...(e.daily.training ? [e.daily.training] : [])];

describe('estimateTargets properties', () => {
  it('E1 valid input → ok or unavailable, never throws, input untouched, deterministic', () => {
    fc.assert(
      fc.property(profileArb, entriesArb, (profile, entries) => {
        const before = JSON.stringify({ profile, entries });
        const input = deepFreeze({ profile, entries, review: null, today: TODAY });
        const a = estimateTargets(input);
        expect(a.ok || a.error === 'unavailable').toBe(true);
        expect(JSON.stringify({ profile, entries })).toBe(before);
        expect(estimateTargets(input)).toEqual(a);
      }),
      OPTS,
    );
  });

  it('E2 ranges are ranges and never below the highest BMR', () => {
    fc.assert(
      fc.property(profileArb, entriesArb, (p, entries) => {
        const e = value(run(p, entries));
        if (!e) return;
        const floor = bmrMaxOf(p, e);
        for (const d of days(e)) {
          expect(d.kcal.min).toBeLessThan(d.kcal.max);
          expect(d.proteinG.min).toBeLessThan(d.proteinG.max);
          expect(d.kcal.min).toBeGreaterThanOrEqual(floor);
        }
      }),
      OPTS,
    );
  });

  it('E3 training ≥ rest at both ends; absent without sessions', () => {
    fc.assert(
      fc.property(profileArb, entriesArb, (p, entries) => {
        const e = value(run(p, entries));
        if (!e) return;
        const t = e.daily.training;
        if (p.trainingDay.length === 0) {
          expect(t).toBeUndefined();
          return;
        }
        expect(t?.kcal.min).toBeGreaterThanOrEqual(e.daily.rest.kcal.min);
        expect(t?.kcal.max).toBeGreaterThanOrEqual(e.daily.rest.kcal.max);
        const base = { bmrMin: 1500, bmrMax: 1700, pal: PAL.mixed, extraWiden: 0 };
        expect(rawEnergyRange({ ...base, sessions: sessionsKcal([], 80) })).toEqual(
          rawEnergyRange({ ...base, sessions: [0, 0] }),
        );
      }),
      OPTS,
    );
  });

  it('E4 monotonic in minutes, intensity and weight', () => {
    const trainingProfile = profileArb.filter((p) => p.trainingDay.length > 0);
    fc.assert(
      fc.property(
        trainingProfile,
        weightArb,
        fc.nat(),
        fc.integer({ min: 1, max: 20 }),
        (p, kg, pick, more) => {
          const i = pick % p.trainingDay.length;
          const s = p.trainingDay[i];
          if (!s) return;
          const entries = [{ date: TODAY, weightKg: kg }];
          const longer = p.trainingDay.map((x, j) =>
            j === i ? { ...x, minutes: Math.min(240, x.minutes + more) } : x,
          );
          const harder = p.trainingDay.map((x, j) =>
            j === i ? { ...x, intensity: 'vigorous' as const } : x,
          );
          const heavier = [
            { date: TODAY, weightKg: Math.min(250, Math.round((kg + more / 10) * 10) / 10) },
          ];
          const base = value(run(p, entries));
          for (const other of [
            value(run({ ...p, trainingDay: longer }, entries)),
            value(run({ ...p, trainingDay: harder }, entries)),
            value(run(p, heavier)),
          ]) {
            if (!base || !other) continue;
            for (const k of ['rest', 'training'] as const)
              for (const m of ['kcal', 'proteinG'] as const) {
                expect(other.daily[k]?.[m].min).toBeGreaterThanOrEqual(base.daily[k]?.[m].min ?? 0);
                expect(other.daily[k]?.[m].max).toBeGreaterThanOrEqual(base.daily[k]?.[m].max ?? 0);
              }
          }
        },
      ),
      OPTS,
    );
  });

  it('E5 width ≥ 20 % before rounding unless the floor binds; rounding is outward', () => {
    fc.assert(
      fc.property(profileArb, entriesArb, (p, entries) => {
        const e = value(run(p, entries));
        if (!e) return;
        const bmrMax = bmrMaxOf(p, e);
        const extraWiden = e.basis.bodyFatUsed ? bodyFatWiden(e.basis.bodyFatUsed.ageDays) : 0;
        const base = { bmrMin: bmrMinOf(p, e), bmrMax, pal: e.basis.pal, extraWiden };
        const kg = e.basis.weightKg;
        const pairs: [DayEstimate, readonly [number, number]][] = [[e.daily.rest, [0, 0]]];
        if (e.daily.training) pairs.push([e.daily.training, sessionsKcal(p.trainingDay, kg)]);
        for (const [d, sessions] of pairs) {
          const [lo, hi] = rawEnergyRange({ ...base, sessions });
          const mid = (lo + hi) / 2;
          expect((hi - lo) / mid).toBeGreaterThanOrEqual(0.2 - 1e-9);
          expect(d.kcal.max % 10).toBe(0);
          expect(d.kcal.min % 10).toBe(0);
          expect(d.kcal.max).toBeGreaterThanOrEqual(hi);
          expect(d.kcal.max - hi).toBeLessThan(10);
          if (lo >= Math.ceil(bmrMax) + 10) expect(d.kcal.min).toBeLessThanOrEqual(lo);
          expect(d.kcal.min).toBeGreaterThan(Math.min(lo, bmrMax) - 10);
          const [gLo, gHi] = e.basis.proteinGPerKg;
          expect(d.proteinG.min % 5).toBe(0);
          expect(d.proteinG.min).toBeLessThanOrEqual(gLo * kg + 1e-9);
          expect(d.proteinG.max).toBeGreaterThanOrEqual(gHi * kg - 1e-9);
          // Tight: exact in integer units of 1/1000 g (g/kg has 2 decimals, kg has 1).
          const lo1000 = Math.round(gLo * 100) * Math.round(kg * 10);
          const hi1000 = Math.round(gHi * 100) * Math.round(kg * 10);
          expect(lo1000 - d.proteinG.min * 1000).toBeLessThan(5000);
          expect(d.proteinG.max * 1000 - hi1000).toBeLessThan(5000);
          expect(d.proteinG.min * 1000).toBeLessThanOrEqual(lo1000);
          expect(d.proteinG.max * 1000).toBeGreaterThanOrEqual(hi1000);
        }
      }),
      OPTS,
    );
  });

  it('E6 adding a fresh body-fat reading only adds cunningham and keeps a hull', () => {
    fc.assert(
      fc.property(profileArb, weightArb, bodyFatArb, (p, kg, bf) => {
        const a = value(run(p, [{ date: TODAY, weightKg: kg }]));
        const b = value(run(p, [{ date: TODAY, weightKg: kg, bodyFatPct: bf }]));
        if (!a || !b) return;
        expect(b.bmr.methods).toEqual([...a.bmr.methods, 'cunningham']);
        expect(b.bmr.min).toBeLessThanOrEqual(a.bmr.min);
        expect(b.bmr.max).toBeGreaterThanOrEqual(a.bmr.max);
      }),
      OPTS,
    );
  });

  it('E7 review: same key within tolerance confirms; any key field change resets', () => {
    const delta = fc.integer({ min: -20, max: 20 }).map((n) => n / 10);
    fc.assert(
      fc.property(
        profileArb,
        weightArb,
        bodyFatArb,
        delta,
        delta,
        fc.nat(5),
        (p, kg, bf, dw, dbf, field) => {
          const e = value(run(p, [{ date: TODAY, weightKg: kg, bodyFatPct: bf }]));
          if (!e) return;
          const snap = reviewSnapshot(e);
          const moved = {
            ...snap,
            weightKg: snap.weightKg + dw,
            bodyFatPct: (snap.bodyFatPct ?? 0) + dbf,
          };
          expect(reviewStatusFor(snap, moved)).toBe('confirmedByDietitian');
          const changed: EstimateProfile[] = [
            { ...p, sex: p.sex === 'male' ? 'female' : 'male' },
            { ...p, birthYear: p.birthYear === 2007 ? 2006 : p.birthYear + 1 },
            { ...p, heightCm: p.heightCm === 230 ? 229.5 : p.heightCm + 0.5 },
            { ...p, dailyActivity: p.dailyActivity === 'seated' ? 'mixed' : 'seated' },
            p.trainingDay.length === 0
              ? {
                  ...p,
                  trainingDay: [{ kind: 'run', minutes: 30, intensity: 'moderate' }],
                  trainingDaysPerWeek: 1,
                }
              : {
                  ...p,
                  trainingDaysPerWeek: p.trainingDaysPerWeek === 7 ? 6 : p.trainingDaysPerWeek + 1,
                },
            p.trainingDay.length === 0
              ? {
                  ...p,
                  trainingDay: [{ kind: 'other', minutes: 10, intensity: 'vigorous' }],
                  trainingDaysPerWeek: 2,
                }
              : {
                  ...p,
                  trainingDay: p.trainingDay.map((s, j) =>
                    j === 0 ? { ...s, minutes: s.minutes === 10 ? 11 : s.minutes - 1 } : s,
                  ),
                },
          ];
          const q = changed[field];
          if (!q) return;
          const r = value(run(q, [{ date: TODAY, weightKg: kg, bodyFatPct: bf }], snap));
          if (r) expect(r.daily.rest.kcal.reviewStatus).toBe('pending');
        },
      ),
      OPTS,
    );
  });
});
