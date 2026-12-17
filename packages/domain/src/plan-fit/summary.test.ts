import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { addDays } from '../dates';
import { SLOT_ORDER } from '../plan-rules/types';
import {
  deepFreeze,
  loggedArb,
  must,
  obs,
  RUNS,
  START,
  timelineArb,
} from '../../test/arbitraries/plan-fit';
import {
  energyGap,
  evaluatePlanFit,
  floorPct,
  planFitSummary,
  proteinGap,
  type LoggedWeek,
  type Observation,
  type PlanFitStatus,
} from './index';

const at = (n: number) => addDays(START, n);

describe('planFitSummary (AC8)', () => {
  const tl = [obs({ at: START })];
  const today = at(40);
  const status = evaluatePlanFit({ timeline: tl, logged: [], today });

  it('repeats plan values and estimate bounds, with floored gaps and questions', () => {
    const s = must(planFitSummary({ status, timeline: tl, logged: [], today }));
    expect(s).toEqual({
      v: 1,
      asOf: today,
      plan: {
        version: 1,
        effectiveFrom: '2026-12-01',
        sources: { kcal: 'dietitian', proteinG: 'dietitian' },
      },
      dayTypes: {
        training: {
          planKcal: 2200,
          estKcal: [2800, 3200],
          planProteinG: 130,
          estProteinG: [130, 180],
        },
        rest: { planKcal: 2000, estKcal: [2500, 2900], planProteinG: 120, estProteinG: [120, 160] },
      },
      method: { energy: 'mifflinStJeor', activityFactor: [1.55, 1.7], proteinGPerKg: [1.6, 2.2] },
      training: { daysPerWeek: 4, minutesPerWeek: 240, source: 'routine' },
      trend: [0, 1, 2, 3, 4, 5].map((i) => ({
        weekStart: at(7 * i),
        trainingDays: 4,
        trainingMin: 240,
        energyGapPct: 20,
        proteinGapPct: 0,
      })),
      signals: [{ kind: 'energyBelowEstimate', since: at(20), gapPct: 20 }],
      questions: ['trainingLoadAccounted', 'energyForTraining'],
      uncertainty: { energyPct: 10 },
    });
  });

  it('is null without an observation and skips weeks before the first one', () => {
    expect(planFitSummary({ status, timeline: [], logged: [], today })).toBeNull();
    const s = planFitSummary({
      status: { kinds: [], planVersion: 1 },
      timeline: tl,
      logged: [],
      today: at(10),
    });
    expect(s?.trend.map((p) => p.weekStart)).toEqual([at(0), at(7)]);
    expect(s?.signals).toEqual([]);
    expect(s?.questions).toEqual([]);
  });

  it('shows unknown gaps and no method without an estimate', () => {
    const s = planFitSummary({
      status: { kinds: [], planVersion: 1 },
      timeline: [obs({ at: START, est: null })],
      logged: [],
      today: at(3),
    });
    expect(s?.method).toBeNull();
    expect(s?.dayTypes.rest).toEqual({
      planKcal: 2000,
      estKcal: null,
      planProteinG: 120,
      estProteinG: null,
    });
    expect(s?.trend[0]).toMatchObject({ energyGapPct: null, proteinGapPct: null });
    const stale = planFitSummary({
      status: { kinds: [{ kind: 'energyBelowEstimate', since: START }], planVersion: 1 },
      timeline: [obs({ at: START, est: null })],
      logged: [],
      today: at(3),
    });
    expect(stale?.signals).toEqual([{ kind: 'energyBelowEstimate', since: START, gapPct: 0 }]);
  });

  it('summarises skipped slots over the counted weeks and keeps the most skipped', () => {
    const slots = [...SLOT_ORDER];
    const t2 = [obs({ at: START, slots, plan: { training: [3000, 200], rest: [3000, 200] } })];
    const logged: LoggedWeek[] = slots.flatMap((slot, j) =>
      [0, 1, 2, 3].map((w) => ({
        weekStart: at(7 * w),
        slot,
        logged: 5,
        skipped: w === 3 ? 2 : j < 4 ? 5 : 3,
      })),
    );
    const st = evaluatePlanFit({ timeline: t2, logged, today: at(28) });
    expect(st.kinds).toHaveLength(8);
    const s = must(planFitSummary({ status: st, timeline: t2, logged, today: at(28) }));
    expect(s.signals).toEqual([
      { kind: 'slotOftenSkipped', slot: 'breakfast', skippedPct: 85, weeks: 4 },
      { kind: 'slotOftenSkipped', slot: 'midMorning', skippedPct: 85, weeks: 4 },
      { kind: 'slotOftenSkipped', slot: 'lunch', skippedPct: 85, weeks: 4 },
    ]);
    expect(s.questions).toEqual(['slotTiming']);
    const thin = planFitSummary({
      status: {
        kinds: [{ kind: 'slotOftenSkipped', slot: 'lunch', since: at(14) }],
        planVersion: 1,
      },
      timeline: t2,
      logged: [],
      today: at(28),
    });
    expect(thin?.signals).toEqual([
      { kind: 'slotOftenSkipped', slot: 'lunch', skippedPct: 0, weeks: 0 },
    ]);
    const noSlot = planFitSummary({
      status: { kinds: [{ kind: 'slotOftenSkipped', since: at(14) }], planVersion: 1 },
      timeline: t2,
      logged,
      today: at(28),
    });
    expect(noSlot?.signals).toEqual([]);
  });

  it('a raised protein signal asks about the protein range', () => {
    const s = planFitSummary({
      status: { kinds: [{ kind: 'proteinBelowEstimate', since: at(1) }], planVersion: 1 },
      timeline: [obs({ at: START, plan: { training: [3000, 100], rest: [3000, 100] } })],
      logged: [],
      today: at(30),
    });
    expect(s?.signals).toEqual([{ kind: 'proteinBelowEstimate', since: at(1), gapPct: 20 }]);
    expect(s?.questions).toEqual(['proteinRange']);
  });

  it('floors percentages to multiples of 5 and never below 0', () => {
    expect(floorPct(0.2086)).toBe(20);
    expect(floorPct(0.19999999999999998)).toBe(20);
    expect(floorPct(0.1999)).toBe(15);
    expect(floorPct(-0.3)).toBe(0);
  });

  it('a max-size summary stays within 1,400 characters, trimming slots then old trend weeks', () => {
    const slots = [...SLOT_ORDER];
    const big = (n: number): Observation => ({
      at: at(7 * n),
      plan: {
        version: 99999,
        effectiveFrom: '2026-12-31',
        sources: { kcal: 'dietitian', proteinG: 'dietitian' },
        slots,
        training: { kcal: 1000, proteinG: 0 },
        rest: { kcal: 1000, proteinG: 0 },
      },
      estimate: {
        training: { kcal: [9980, 9990], proteinG: [980, 990] },
        rest: { kcal: [9980, 9990], proteinG: [980, 990] },
        method: {
          energy: 'mifflinStJeor',
          activityFactor: [1.55, 1.85],
          proteinGPerKg: [1.6, 2.2],
        },
      },
      training: { daysPerWeek: 7, minutesPerWeek: 2100 - 15 * (n % 2), source: 'routine' },
    });
    const timeline = Array.from({ length: 31 }, (_, n) => big(n));
    const logged: LoggedWeek[] = slots.flatMap((slot) =>
      Array.from({ length: 30 }, (_, w) => ({ weekStart: at(7 * w), slot, logged: 7, skipped: 6 })),
    );
    const status: PlanFitStatus = {
      kinds: [
        { kind: 'energyBelowEstimate', since: at(20) },
        { kind: 'proteinBelowEstimate', since: at(20) },
        ...slots.map((slot) => ({ kind: 'slotOftenSkipped' as const, slot, since: at(14) })),
      ],
      planVersion: 99999,
    };
    const s = must(planFitSummary({ status, timeline, logged, today: at(213) }));
    expect(JSON.stringify(s).length).toBeLessThanOrEqual(1400);
    expect(s.signals.map((x) => x.kind)).toEqual([
      'energyBelowEstimate',
      'proteinBelowEstimate',
      'slotOftenSkipped',
    ]);
    expect(s.trend.length).toBeGreaterThanOrEqual(4);
    expect(s.trend[s.trend.length - 1]?.weekStart).toBe(at(210));
    expect(s.questions).toEqual([
      'trainingLoadAccounted',
      'energyForTraining',
      'proteinRange',
      'slotTiming',
    ]);
  });
});

describe('F6 provenance', () => {
  it('every number comes from the inputs, percentages never overstate, no identifying keys', () => {
    fc.assert(
      fc.property(timelineArb, loggedArb(30), fc.integer({ min: 0, max: 220 }), (tl, logged, t) => {
        const today = at(t);
        const status = evaluatePlanFit({ timeline: tl, logged, today });
        const s = planFitSummary(deepFreeze({ status, timeline: tl, logged, today }));
        if (!s) return;
        const kcal = new Set<number>();
        const prot = new Set<number>();
        for (const o of tl) {
          for (const dt of ['training', 'rest'] as const) {
            const p = o.plan[dt];
            if (p.kcal !== null) kcal.add(p.kcal);
            if (p.proteinG !== null) prot.add(p.proteinG);
            o.estimate?.[dt].kcal.forEach((v) => kcal.add(v));
            o.estimate?.[dt].proteinG.forEach((v) => prot.add(v));
          }
        }
        for (const dt of ['training', 'rest'] as const) {
          const d = s.dayTypes[dt];
          for (const v of [d.planKcal, ...(d.estKcal ?? [])])
            if (v !== null) expect(kcal.has(v)).toBe(true);
          for (const v of [d.planProteinG, ...(d.estProteinG ?? [])])
            if (v !== null) expect(prot.has(v)).toBe(true);
        }
        const cur = must([...tl].reverse().find((o) => o.at <= today));
        for (const sig of s.signals) {
          if (sig.kind === 'slotOftenSkipped') {
            expect(sig.skippedPct % 5).toBe(0);
            continue;
          }
          const g = must((sig.kind === 'energyBelowEstimate' ? energyGap : proteinGap)(cur));
          expect(sig.gapPct % 5).toBe(0);
          expect(sig.gapPct).toBeLessThanOrEqual(g * 100 + 1e-6);
        }
        for (const p of s.trend) {
          for (const v of [p.energyGapPct, p.proteinGapPct]) if (v !== null) expect(v % 5).toBe(0);
        }
        const json = JSON.stringify(s);
        expect(json).not.toMatch(/"(id|name|weight\w*|person\w*|foods?|notes?)"\s*:/i);
        expect(json.length).toBeLessThanOrEqual(1400);
        expect(planFitSummary({ status, timeline: tl, logged, today })).toEqual(s);
      }),
      { numRuns: RUNS, seed: 6 },
    );
  });
});
