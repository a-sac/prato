import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { addDays } from '../dates';
import {
  deepFreeze,
  must,
  loggedArb,
  obs,
  RUNS,
  START,
  timelineArb,
} from '../../test/arbitraries/plan-fit';
import {
  appendObservation,
  applyPlanFitAction,
  DEFAULT_PLAN_FIT_PREFS,
  evaluatePlanFit,
  PLAN_FIT_ACTIONS,
  planFitSummary,
  planFitView,
  validatePlanFitDoc,
  type Observation,
  type PlanFitDoc,
} from './index';

const doc = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  v: 1,
  timeline: [obs({ at: START })],
  prefs: DEFAULT_PLAN_FIT_PREFS,
  ...over,
});

const codes = (x: unknown): string[] => {
  const r = validatePlanFitDoc(x);
  return r.ok ? [] : (r.issues ?? []).map((i) => `${i.code}@${i.path}`);
};

const withObs = (patch: (o: Record<string, unknown>) => unknown): Record<string, unknown> => {
  const o = JSON.parse(JSON.stringify(obs({ at: START }))) as Record<string, unknown>;
  return doc({ timeline: [patch(o) ?? o] });
};

describe('validatePlanFitDoc (AC9)', () => {
  it('accepts a valid document, with and without an ack or an estimate', () => {
    expect(validatePlanFitDoc(doc())).toEqual({ ok: true, value: doc() });
    expect(codes(doc({ timeline: [] }))).toEqual([]);
    expect(codes(doc({ timeline: [obs({ at: START, est: null })] }))).toEqual([]);
    expect(
      codes(doc({ prefs: { enabled: false, ack: { kind: 'snooze', until: '2027-02-01' } } })),
    ).toEqual([]);
    expect(
      codes(
        doc({
          prefs: {
            enabled: true,
            ack: { kind: 'reviewed', planVersion: 2, kinds: ['slotOftenSkipped'] },
          },
        }),
      ),
    ).toEqual([]);
  });

  it('rejects the wrong envelope', () => {
    for (const bad of [
      null,
      [],
      'x',
      { v: 2, timeline: [], prefs: DEFAULT_PLAN_FIT_PREFS },
      { v: 1, timeline: [] },
    ])
      expect(codes(bad)).toEqual(['badShape@']);
    expect(codes(doc({ timeline: {} }))).toEqual(['badShape@timeline']);
  });

  it('reports dates, bounds, finiteness, shape, size and order', () => {
    expect(codes(withObs((o) => ({ ...o, at: '2027-02-30' })))).toEqual(['badDate@timeline.0.at']);
    expect(codes(withObs((o) => ({ ...o, at: '1999-12-31' })))).toEqual(['badDate@timeline.0.at']);
    expect(codes(withObs((o) => ({ ...o, at: 5 })))).toEqual(['badShape@timeline.0.at']);
    expect(codes(withObs((o) => ({ ...o, extra: 1 })))).toEqual(['badShape@timeline.0']);
    expect(
      codes(
        withObs((o) => ({
          ...o,
          training: { daysPerWeek: 8, minutesPerWeek: 0, source: 'routine' },
        })),
      ),
    ).toEqual(['outOfBounds@timeline.0.training.daysPerWeek']);
    expect(
      codes(
        withObs((o) => ({
          ...o,
          training: { daysPerWeek: 1.5, minutesPerWeek: Infinity, source: 'x' },
        })),
      ),
    ).toEqual([
      'badShape@timeline.0.training.daysPerWeek',
      'notFinite@timeline.0.training.minutesPerWeek',
      'badShape@timeline.0.training.source',
    ]);
    expect(codes(withObs((o) => ({ ...o, training: null })))).toEqual([
      'badShape@timeline.0.training',
    ]);
    const tooMany = Array.from({ length: 53 }, (_, i) => obs({ at: addDays(START, i) }));
    expect(codes(doc({ timeline: tooMany }))).toEqual(['tooMany@timeline']);
    expect(codes(doc({ timeline: [obs({ at: START }), obs({ at: START })] }))).toEqual([
      'outOfOrder@timeline.1.at',
    ]);
  });

  it('checks the plan part', () => {
    const plan = (p: Record<string, unknown>) =>
      withObs((o) => ({ ...o, plan: { ...(o.plan as Record<string, unknown>), ...p } }));
    expect(codes(plan({ version: 0 }))).toEqual(['outOfBounds@timeline.0.plan.version']);
    expect(codes(plan({ effectiveFrom: null }))).toEqual([]);
    expect(codes(plan({ effectiveFrom: 'x' }))).toEqual(['badDate@timeline.0.plan.effectiveFrom']);
    expect(codes(plan({ sources: { kcal: 'guess', proteinG: null } }))).toEqual([
      'badShape@timeline.0.plan.sources.kcal',
    ]);
    expect(codes(plan({ sources: null }))).toEqual(['badShape@timeline.0.plan.sources']);
    expect(codes(plan({ slots: ['dinner', 'lunch'] }))).toEqual(['badShape@timeline.0.plan.slots']);
    expect(codes(plan({ slots: ['brunch'] }))).toEqual(['badShape@timeline.0.plan.slots']);
    expect(codes(plan({ rest: { kcal: 20000, proteinG: null } }))).toEqual([
      'outOfBounds@timeline.0.plan.rest.kcal',
    ]);
    expect(codes(plan({ rest: { kcal: 'a', proteinG: Number.NaN } }))).toEqual([
      'badShape@timeline.0.plan.rest.kcal',
      'notFinite@timeline.0.plan.rest.proteinG',
    ]);
    expect(codes(plan({ training: [] }))).toEqual(['badShape@timeline.0.plan.training']);
    expect(codes(withObs((o) => ({ ...o, plan: null })))).toEqual(['badShape@timeline.0.plan']);
  });

  it('checks the estimate part', () => {
    const est = (e: unknown) => withObs((o) => ({ ...o, estimate: e }));
    const ok = must(obs({ at: START }).estimate);
    expect(codes(est({ ...ok, rest: { kcal: [2900, 2500], proteinG: [1, 2] } }))).toEqual([
      'outOfBounds@timeline.0.estimate.rest.kcal',
    ]);
    expect(codes(est({ ...ok, rest: { kcal: [0, 2500], proteinG: [1, 2] } }))).toEqual([
      'outOfBounds@timeline.0.estimate.rest.kcal.0',
    ]);
    expect(codes(est({ ...ok, rest: { kcal: [2500], proteinG: [1, 2] } }))).toEqual([
      'badShape@timeline.0.estimate.rest.kcal',
    ]);
    expect(codes(est({ ...ok, training: 1 }))).toEqual(['badShape@timeline.0.estimate.training']);
    expect(
      codes(est({ ...ok, method: { ...ok.method, energy: 'x', proteinGPerKg: [9, 9] } })),
    ).toEqual([
      'badShape@timeline.0.estimate.method.energy',
      'outOfBounds@timeline.0.estimate.method.proteinGPerKg.0',
      'outOfBounds@timeline.0.estimate.method.proteinGPerKg.1',
    ]);
    expect(codes(est({ ...ok, method: null }))).toEqual(['badShape@timeline.0.estimate.method']);
    expect(codes(est([]))).toEqual(['badShape@timeline.0.estimate']);
  });

  it('checks prefs', () => {
    const p = (prefs: unknown) => codes(doc({ prefs }));
    expect(p(null)).toEqual(['badShape@prefs']);
    expect(p({ enabled: 1, ack: null })).toEqual(['badShape@prefs.enabled']);
    expect(p({ enabled: true, ack: 'x' })).toEqual(['badShape@prefs.ack']);
    expect(p({ enabled: true, ack: { kind: 'snooze', until: '2027-13-01' } })).toEqual([
      'badDate@prefs.ack.until',
    ]);
    expect(p({ enabled: true, ack: { kind: 'snooze' } })).toEqual(['badShape@prefs.ack']);
    expect(p({ enabled: true, ack: { kind: 'reviewed', planVersion: 1, kinds: [] } })).toEqual([
      'badShape@prefs.ack.kinds',
    ]);
    expect(
      p({
        enabled: true,
        ack: {
          kind: 'reviewed',
          planVersion: 1.5,
          kinds: ['energyBelowEstimate', 'energyBelowEstimate'],
        },
      }),
    ).toEqual(['badShape@prefs.ack.planVersion', 'badShape@prefs.ack.kinds']);
    expect(
      p({ enabled: true, ack: { kind: 'reviewed', planVersion: 1, kinds: ['planAboveEstimate'] } }),
    ).toEqual(['badShape@prefs.ack.kinds']);
  });

  it('accepts every timeline built by appendObservation and every prefs from actions', () => {
    fc.assert(
      fc.property(
        timelineArb,
        fc.array(fc.constantFrom(...PLAN_FIT_ACTIONS), { maxLength: 4 }),
        (xs, actions) => {
          let tl: readonly Observation[] = [];
          for (const o of xs) {
            const r = appendObservation(tl, o);
            if (r.ok) tl = r.value;
          }
          const status = evaluatePlanFit({ timeline: tl, logged: [], today: addDays(START, 250) });
          let prefs = DEFAULT_PLAN_FIT_PREFS;
          for (const a of actions) {
            const r = applyPlanFitAction(prefs, a, { today: START, status });
            if (r.ok) prefs = r.value;
          }
          const d: PlanFitDoc = { v: 1, timeline: tl, prefs };
          expect(codes(d)).toEqual([]);
        },
      ),
      { numRuns: RUNS, seed: 9 },
    );
  });
});

describe('F9 purity', () => {
  it('deep-frozen inputs never throw; two calls give deep-equal results', () => {
    fc.assert(
      fc.property(
        timelineArb,
        loggedArb(20),
        fc.integer({ min: 0, max: 220 }),
        fc.anything(),
        (tl, logged, t, junk) => {
          const today = addDays(START, t);
          const input = deepFreeze({ timeline: tl, logged, today });
          const status = deepFreeze(evaluatePlanFit(input));
          const prefs = deepFreeze(DEFAULT_PLAN_FIT_PREFS);
          expect(planFitView(status, prefs, today)).toEqual(planFitView(status, prefs, today));
          expect(planFitSummary({ ...input, status })).toEqual(
            planFitSummary({ ...input, status }),
          );
          for (const a of PLAN_FIT_ACTIONS)
            expect(applyPlanFitAction(prefs, a, { today, status })).toEqual(
              applyPlanFitAction(prefs, a, { today, status }),
            );
          const frozenDoc = deepFreeze({ v: 1, timeline: tl, prefs });
          expect(validatePlanFitDoc(frozenDoc)).toEqual(validatePlanFitDoc(frozenDoc));
          expect(() => validatePlanFitDoc(deepFreeze(junk))).not.toThrow();
        },
      ),
      { numRuns: RUNS, seed: 10 },
    );
  });
});
