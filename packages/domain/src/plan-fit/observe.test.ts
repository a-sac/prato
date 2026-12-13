import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { addDays, daysBetween } from '../dates';
import type { MacroTargets, PlanRulesContent, Target } from '../plan-rules/types';
import { must, obs, restObs, RUNS, START, timelineArb } from '../../test/arbitraries/plan-fit';
import {
  appendObservation,
  DEFAULT_PLAN_FIT_PREFS,
  validatePlanFitDoc,
  energyGap,
  observe,
  PLAN_FIT_BOUNDS,
  proteinGap,
  recordObservation,
  sameObservation,
  type ObserveInput,
  type Observation,
  type PlanFitEstimate,
} from './index';

const t = (min: number, max: number, source: Target['source'] = 'dietitian'): Target => ({
  min,
  max,
  source,
  reviewStatus: 'pending',
});

const content = (rest: MacroTargets, training?: MacroTargets): PlanRulesContent => ({
  groups: [],
  slots: [
    { kind: 'dinner', dayTypes: ['rest'], exchanges: [] },
    { kind: 'breakfast', dayTypes: ['rest', 'training'], exchanges: [] },
    { kind: 'dinner', dayTypes: ['training'], exchanges: [] },
  ],
  daily: training ? { rest, training } : { rest },
  rules: [],
});

const EST: PlanFitEstimate = {
  training: { kcal: [2800, 3200], proteinG: [130, 180] },
  rest: { kcal: [2500, 2900], proteinG: [120, 160] },
  method: { energy: 'mifflinStJeor', activityFactor: [1.55, 1.7], proteinGPerKg: [1.6, 2.2] },
};

const input = (over: Partial<ObserveInput> = {}): ObserveInput => ({
  at: START,
  plan: {
    version: 3,
    effectiveFrom: '2026-12-01',
    content: content(
      { kcal: t(1900, 2100), proteinG: t(110, 130) },
      { kcal: t(2200, 2200), proteinG: t(130, 131) },
    ),
  },
  estimate: EST,
  training: { daysPerWeek: 4, minutesPerWeek: 240, source: 'routine' },
  ...over,
});

describe('observe (AC1)', () => {
  it('takes the midpoint of dietitian or derived targets per day type', () => {
    const o = observe(input());
    expect(o.plan.rest).toEqual({ kcal: 2000, proteinG: 120 });
    expect(o.plan.training).toEqual({ kcal: 2200, proteinG: 131 });
    expect(o.plan.sources).toEqual({ kcal: 'dietitian', proteinG: 'dietitian' });
    expect(o.plan.slots).toEqual(['breakfast', 'dinner']);
    expect(o.plan.version).toBe(3);
    expect(o.estimate).toEqual(EST);
  });

  it('never compares an estimate with itself: estimated or missing targets give null', () => {
    const o = observe(
      input({
        plan: {
          version: 1,
          effectiveFrom: null,
          content: content(
            { kcal: t(2000, 2000, 'estimated') },
            { kcal: t(2100, 2300, 'derived') },
          ),
          derivedComplete: { training: { kcal: true } },
        },
      }),
    );
    expect(o.plan.rest).toEqual({ kcal: null, proteinG: null });
    expect(o.plan.training).toEqual({ kcal: 2200, proteinG: null });
    expect(o.plan.sources).toEqual({ kcal: 'mixed', proteinG: null });
    expect(energyGap(o)).toBeNull();
  });

  it('never compares a partial derived target: null with a derivedPartial source', () => {
    const derived = content(
      { kcal: t(1500, 1700, 'derived'), proteinG: t(90, 110, 'derived') },
      { kcal: t(1700, 1900, 'derived'), proteinG: t(100, 120, 'derived') },
    );
    const at = (derivedComplete?: ObserveInput['plan']['derivedComplete']) =>
      observe(
        input({
          plan: {
            version: 1,
            effectiveFrom: null,
            content: derived,
            ...(derivedComplete ? { derivedComplete } : {}),
          },
        }),
      );
    // Not declared complete (fail closed), declared partial, or only one day type complete.
    for (const o of [at(), at({ rest: { kcal: false, proteinG: false } })]) {
      expect(o.plan.rest).toEqual({ kcal: null, proteinG: null });
      expect(o.plan.training).toEqual({ kcal: null, proteinG: null });
      expect(o.plan.sources).toEqual({ kcal: 'derivedPartial', proteinG: 'derivedPartial' });
      expect(energyGap(o)).toBeNull();
      expect(proteinGap(o)).toBeNull();
    }
    const half = at({ rest: { kcal: true, proteinG: true }, training: { kcal: false } });
    expect(half.plan.rest).toEqual({ kcal: 1600, proteinG: 100 });
    expect(half.plan.training).toEqual({ kcal: null, proteinG: null });
    expect(half.plan.sources).toEqual({ kcal: 'derivedPartial', proteinG: 'derivedPartial' });
    expect(energyGap(half)).toBeNull();
    const full = at({
      rest: { kcal: true, proteinG: true },
      training: { kcal: true, proteinG: true },
    });
    expect(full.plan.training).toEqual({ kcal: 1800, proteinG: 110 });
    expect(full.plan.sources).toEqual({ kcal: 'derived', proteinG: 'derived' });
    expect(energyGap(full)).not.toBeNull();
  });

  it('a training day without its own block reads the rest block completeness', () => {
    const restOnly = content({ kcal: t(2000, 2000, 'derived') });
    const o = observe(
      input({
        plan: {
          version: 1,
          effectiveFrom: null,
          content: restOnly,
          derivedComplete: { rest: { kcal: true }, training: { kcal: false } },
        },
      }),
    );
    expect(o.plan.training.kcal).toBe(2000);
    expect(o.plan.sources.kcal).toBe('derived');
  });

  it('property: a derived target not flagged complete never yields a plan value or a gap', () => {
    const macroFlags = fc.record(
      { kcal: fc.boolean(), proteinG: fc.boolean() },
      { requiredKeys: [] },
    );
    const complete = fc.option(
      fc.record({ rest: macroFlags, training: macroFlags }, { requiredKeys: [] }),
      { nil: undefined },
    );
    const src = fc.constantFrom<Target['source']>('dietitian', 'derived', 'estimated');
    const tg = fc
      .tuple(fc.integer({ min: 500, max: 4000 }), fc.integer({ min: 0, max: 400 }), src)
      .map(([a, w, s]) => t(a, a + w, s));
    const pg = fc
      .tuple(fc.integer({ min: 20, max: 300 }), fc.integer({ min: 0, max: 40 }), src)
      .map(([a, w, s]) => t(a, a + w, s));
    fc.assert(
      fc.property(
        tg,
        pg,
        fc.option(fc.tuple(tg, pg), { nil: undefined }),
        complete,
        fc.integer({ min: 0, max: 7 }),
        (rk, rp, tr, derivedComplete, days) => {
          const c = content({ kcal: rk, proteinG: rp }, tr && { kcal: tr[0], proteinG: tr[1] });
          const o = observe({
            at: START,
            plan: {
              version: 1,
              effectiveFrom: null,
              content: c,
              ...(derivedComplete ? { derivedComplete } : {}),
            },
            estimate: EST,
            training: { daysPerWeek: days, minutesPerWeek: 0, source: 'routine' },
          });
          for (const dt of ['training', 'rest'] as const) {
            const block = dt === 'training' && c.daily.training ? 'training' : 'rest';
            for (const m of ['kcal', 'proteinG'] as const) {
              const tgt = must(c.daily[block])[m];
              const usable =
                tgt?.source === 'dietitian' ||
                (tgt?.source === 'derived' && derivedComplete?.[block]?.[m] === true);
              if (!usable) expect(o.plan[dt][m]).toBeNull();
              const weight = dt === 'training' ? days : 7 - days;
              const g = m === 'kcal' ? energyGap(o) : proteinGap(o);
              if (!usable && weight > 0) expect(g).toBeNull();
            }
          }
        },
      ),
      { numRuns: RUNS },
    );
  });

  it('training days fall back to rest targets', () => {
    const o = observe(
      input({
        plan: { version: 1, effectiveFrom: null, content: content({ kcal: t(2000, 2000) }) },
      }),
    );
    expect(o.plan.training.kcal).toBe(2000);
    expect(o.plan.sources.kcal).toBe('dietitian');
  });

  it('reports a one-sided source when one day type has none', () => {
    const o = observe(
      input({
        plan: {
          version: 1,
          effectiveFrom: null,
          content: content({ proteinG: t(100, 100) }, { kcal: t(2000, 2000) }),
        },
      }),
    );
    expect(o.plan.sources).toEqual({ kcal: 'dietitian', proteinG: 'dietitian' });
    const o2 = observe(
      input({
        plan: {
          version: 1,
          effectiveFrom: null,
          content: content({ kcal: t(2000, 2000) }, { proteinG: t(100, 100) }),
        },
      }),
    );
    expect(o2.plan.sources).toEqual({ kcal: 'dietitian', proteinG: 'dietitian' });
  });

  it('rounds kcal to 10, protein to 1 g and minutes to 15, so jitter is not a change', () => {
    const a = observe(input());
    const b = observe(
      input({
        at: addDays(START, 1),
        estimate: {
          ...EST,
          training: { kcal: [2801.4, 3198], proteinG: [130.2, 179.6] },
        },
        training: { daysPerWeek: 4.2, minutesPerWeek: 244, source: 'routine' },
      }),
    );
    expect(b.training).toEqual({ daysPerWeek: 4, minutesPerWeek: 240, source: 'routine' });
    expect(sameObservation(a, b)).toBe(true);
  });

  it('turns implausible or missing estimate parts into no estimate (unknown, never a claim)', () => {
    const bad: unknown[] = [
      { ...EST, rest: { kcal: [Number.NaN, 2000], proteinG: [1, 2] } },
      { ...EST, rest: { kcal: [0, 2000], proteinG: [100, 120] } },
      { ...EST, rest: { kcal: [2000, 20000], proteinG: [100, 120] } },
      { ...EST, rest: { kcal: [2000], proteinG: [100, 120] } },
      { ...EST, rest: { kcal: ['a', 2000], proteinG: [100, 120] } },
      { ...EST, method: { ...EST.method, energy: 'other' } },
      { ...EST, method: undefined },
      { training: undefined, rest: EST.rest, method: EST.method },
    ];
    for (const e of bad)
      expect(observe(input({ estimate: e as PlanFitEstimate })).estimate).toBeNull();
    expect(observe(input({ estimate: null })).estimate).toBeNull();
    const swapped = observe(
      input({ estimate: { ...EST, rest: { kcal: [2900, 2500], proteinG: [160, 120] } } }),
    );
    expect(swapped.estimate?.rest).toEqual({ kcal: [2500, 2900], proteinG: [120, 160] });
  });

  it('clamps the training load and ignores non-finite values', () => {
    const o = observe(
      input({ training: { daysPerWeek: 9, minutesPerWeek: 9999, source: 'week' } }),
    );
    expect(o.training).toEqual({ daysPerWeek: 7, minutesPerWeek: 2100, source: 'week' });
    const n = observe(
      input({
        training: { daysPerWeek: Number.NaN, minutesPerWeek: Infinity, source: 'x' as 'week' },
      }),
    );
    expect(n.training).toEqual({ daysPerWeek: 0, minutesPerWeek: 0, source: 'routine' });
  });

  it('turns a non-finite or out-of-range plan target into null', () => {
    const o = observe(
      input({
        plan: {
          version: 1,
          effectiveFrom: null,
          content: content({ kcal: t(Number.NaN, 2000), proteinG: t(5000, 5000) }),
        },
      }),
    );
    expect(o.plan.rest).toEqual({ kcal: null, proteinG: null });
  });
});

describe('observe output always validates (AC9)', () => {
  it('drops a back-dated or mistyped effectiveFrom and clamps the version', () => {
    for (const effectiveFrom of ['1999-12-31', '0025-12-01', 'nope']) {
      const o = observe(input({ plan: { ...input().plan, effectiveFrom: effectiveFrom } }));
      expect(o.plan.effectiveFrom).toBeNull();
    }
    expect(observe(input({ plan: { ...input().plan, version: 0 } })).plan.version).toBe(1);
    expect(observe(input({ plan: { ...input().plan, version: 1e9 } })).plan.version).toBe(
      PLAN_FIT_BOUNDS.version.max,
    );
    expect(observe(input({ plan: { ...input().plan, version: 2.6 } })).plan.version).toBe(3);
    expect(observe(input({ plan: { ...input().plan, version: Number.NaN } })).plan.version).toBe(1);
  });

  it('every observe() result is a valid one-entry timeline', () => {
    const num = fc.oneof(
      fc.double(),
      fc.integer({ min: -100000, max: 200000 }),
      fc.integer({ min: 1, max: 3000 }),
      fc.double({ min: 0, max: 5, noNaN: true }),
      fc.constantFrom(Number.NaN, Infinity, -Infinity),
    );
    const range = fc.tuple(num, num);
    const day = fc.record({ kcal: range, proteinG: range });
    const estimate = fc.option(
      fc.record({
        training: day,
        rest: day,
        method: fc.record({
          energy: fc.constantFrom('mifflinStJeor', 'other'),
          activityFactor: range,
          proteinGPerKg: range,
        }),
      }),
    );
    const date = fc.oneof(
      fc.constant(null),
      fc.constantFrom('1999-12-31', '0025-12-01', '2026-02-30', 'x', '2026-12-01'),
      fc
        .date({ min: new Date('0001-01-01'), max: new Date('9999-12-31'), noInvalidDate: true })
        .map((d) => d.toISOString().slice(0, 10)),
    );
    const tgt = fc
      .tuple(num, num, fc.constantFrom('dietitian', 'derived', 'estimated'))
      .map(([a, b, source]) => t(a, b, source));
    fc.assert(
      fc.property(
        num,
        date,
        tgt,
        tgt,
        estimate,
        num,
        num,
        (version, effectiveFrom, kcal, proteinG, est, days, minutes) => {
          const o = observe({
            at: START,
            plan: {
              version,
              effectiveFrom: effectiveFrom,
              content: content({ kcal, proteinG }, { kcal, proteinG }),
            },
            estimate: est as PlanFitEstimate | null,
            training: { daysPerWeek: days, minutesPerWeek: minutes, source: 'week' },
          });
          const r = validatePlanFitDoc({ v: 1, timeline: [o], prefs: DEFAULT_PLAN_FIT_PREFS });
          expect(r.ok ? [] : r.issues).toEqual([]);
        },
      ),
      { numRuns: RUNS },
    );
  });
});

describe('energyGap / proteinGap (AC2)', () => {
  it('weights day types by training days against the lower bounds', () => {
    // planWeek = (4·2200 + 3·2000)/7, estLoWeek = (4·2800 + 3·2500)/7 → ≈ 0.2086.
    const o = obs({ at: START });
    expect(energyGap(o)).toBeCloseTo(1 - 14800 / 18700, 12);
    expect(proteinGap(o)).toBeCloseTo(1 - (4 * 130 + 3 * 120) / (4 * 130 + 3 * 120), 12);
  });

  it('is exact on round numbers and positive only when the plan is below the floor', () => {
    expect(energyGap(restObs(START, 2250, 2500))).toBe(0.1);
    expect(energyGap(restObs(START, 2600, 2500))).toBeLessThan(0);
  });

  it('is null when the weighted lower bound is not positive', () => {
    const zero = obs({
      at: START,
      days: 0,
      est: {
        training: [
          [0, 1],
          [0, 1],
        ],
        rest: [
          [0, 1],
          [0, 1],
        ],
      },
    });
    expect(energyGap(zero)).toBeNull();
  });

  it('is null when an input with weight is missing', () => {
    expect(energyGap(obs({ at: START, est: null }))).toBeNull();
    expect(
      energyGap(obs({ at: START, plan: { training: [null, 1], rest: [2000, 1] } })),
    ).toBeNull();
    // With no training days the training value has no weight.
    expect(
      energyGap(obs({ at: START, days: 0, plan: { training: [null, 1], rest: [2000, 1] } })),
    ).not.toBeNull();
    // With 7 training days the rest value has no weight.
    expect(
      energyGap(obs({ at: START, days: 7, plan: { training: [2000, 1], rest: [null, 1] } })),
    ).not.toBeNull();
  });
});

describe('sameObservation', () => {
  it('compares everything but the date', () => {
    const a = obs({ at: START });
    expect(sameObservation(a, { ...a, at: addDays(START, 9) })).toBe(true);
    expect(sameObservation(a, obs({ at: START, days: 3 }))).toBe(false);
    expect(sameObservation(a, obs({ at: START, slots: ['lunch'] }))).toBe(false);
    const odd = { ...a, plan: { ...a.plan, slots: {} } } as unknown as Observation;
    expect(sameObservation(a, odd)).toBe(false);
    const extra = { ...a, plan: { ...a.plan, x: 1 } } as unknown as Observation;
    expect(sameObservation(a, extra)).toBe(false);
    const renamed = { ...a, estimate: null, x: a.estimate } as unknown as Observation;
    const dropped = { ...a, estimate: undefined, x: a.estimate } as unknown as Observation;
    expect(sameObservation(renamed, dropped)).toBe(false);
  });
});

describe('appendObservation (AC3, F7)', () => {
  it('appends a change and ignores a repeat', () => {
    const a = restObs(START, 2000, 2500);
    const r1 = appendObservation([], a);
    expect(r1).toEqual({ ok: true, value: [a] });
    const same = { ...a, at: addDays(START, 3) };
    const r2 = appendObservation([a], same);
    expect(r2.ok && r2.value).toEqual([a]);
  });

  it('rejects an entry that is not strictly newer', () => {
    const a = restObs(START, 2000, 2500);
    const b = restObs(START, 1900, 2500);
    expect(appendObservation([a], b)).toEqual({ ok: false, error: 'outOfOrder' });
    expect(appendObservation([a], { ...b, at: addDays(START, -1) })).toEqual({
      ok: false,
      error: 'outOfOrder',
    });
  });

  it('keeps one anchor older than the horizon and caps the list', () => {
    const tl: Observation[] = [];
    let cur: readonly Observation[] = tl;
    for (let i = 0; i < 80; i++) {
      const r = appendObservation(cur, restObs(addDays(START, i * 5), 1500 + (i % 2) * 100, 2500));
      if (!r.ok) throw new Error('unexpected');
      cur = r.value;
    }
    const last = must(cur[cur.length - 1]);
    const horizon = addDays(last.at, -PLAN_FIT_BOUNDS.horizonDays);
    expect(cur.filter((o) => o.at < horizon).length).toBeLessThanOrEqual(1);
    expect(cur.length).toBeLessThanOrEqual(PLAN_FIT_BOUNDS.timelineCap);
  });

  it('keeps the newest entry older than the horizon as an anchor', () => {
    const a = restObs(START, 2000, 2500);
    const b = restObs(addDays(START, 10), 1900, 2500);
    const c = restObs(addDays(START, 300), 1800, 2500);
    const r = appendObservation([a, b], c);
    expect(r.ok && r.value).toEqual([b, c]);
  });

  it('property: idempotent, strictly increasing, cap and horizon hold', () => {
    fc.assert(
      fc.property(timelineArb, timelineArb, (xs, ys) => {
        let cur: readonly Observation[] = [];
        const shifted = ys.map((o) => ({ ...o, at: addDays(o.at, 400) }));
        for (const o of [...xs, ...shifted]) {
          const r = appendObservation(cur, o);
          if (!r.ok) return false;
          const again = appendObservation(r.value, o);
          expect(again).toEqual(r);
          cur = r.value;
          for (let i = 1; i < cur.length; i++)
            expect(daysBetween(must(cur[i - 1]).at, must(cur[i]).at)).toBeGreaterThan(0);
          expect(cur.length).toBeLessThanOrEqual(PLAN_FIT_BOUNDS.timelineCap);
          const horizon = addDays(o.at, -PLAN_FIT_BOUNDS.horizonDays);
          expect(cur.filter((x) => x.at < horizon).length).toBeLessThanOrEqual(1);
        }
        return true;
      }),
      { numRuns: RUNS, seed: 25 },
    );
  });
});

describe('recordObservation (025d: one change point per day)', () => {
  const a = restObs(START, 2000, 2500);
  const b = restObs(addDays(START, 5), 1900, 2500);

  it('appends a newer change and reports it', () => {
    expect(recordObservation([a], b)).toEqual({
      ok: true,
      value: { timeline: [a, b], changed: true },
    });
  });

  it('leaves the timeline (same reference) unchanged for a repeat, on any later day', () => {
    const tl = [a, b];
    for (const at of [b.at, addDays(b.at, 9)]) {
      const r = recordObservation(tl, { ...b, at });
      expect(r.ok && r.value.timeline).toBe(tl);
      expect(r.ok && r.value.changed).toBe(false);
    }
  });

  it('replaces a same-day entry with the newer value of that day', () => {
    const c = { ...restObs(b.at, 1800, 2500) };
    expect(recordObservation([a, b], c)).toEqual({
      ok: true,
      value: { timeline: [a, c], changed: true },
    });
  });

  it('drops a same-day entry when the value returns to the one before it', () => {
    expect(recordObservation([a, b], { ...a, at: b.at })).toEqual({
      ok: true,
      value: { timeline: [a], changed: true },
    });
  });

  it('rejects an entry older than the last one', () => {
    expect(recordObservation([a, b], { ...a, at: addDays(b.at, -1) })).toEqual({
      ok: false,
      error: 'outOfOrder',
    });
  });

  it('property: idempotent per day, strictly increasing, and the last entry is the newest value', () => {
    fc.assert(
      fc.property(timelineArb, fc.array(fc.nat({ max: 2 }), { maxLength: 20 }), (xs, gaps) => {
        let cur: readonly Observation[] = [];
        let at = START;
        xs.forEach((o, i) => {
          at = addDays(at, gaps[i] ?? 0);
          const next = { ...o, at };
          const r = recordObservation(cur, next);
          if (!r.ok) throw new Error('unexpected');
          const again = recordObservation(r.value.timeline, next);
          expect(again.ok && again.value).toEqual({ timeline: r.value.timeline, changed: false });
          cur = r.value.timeline;
          for (let k = 1; k < cur.length; k++)
            expect(daysBetween(must(cur[k - 1]).at, must(cur[k]).at)).toBeGreaterThan(0);
          const last = cur[cur.length - 1];
          if (last) expect(sameObservation(last, next)).toBe(true);
          expect(cur.length).toBeLessThanOrEqual(PLAN_FIT_BOUNDS.timelineCap);
        });
        return true;
      }),
      { numRuns: RUNS, seed: 251 },
    );
  });
});
