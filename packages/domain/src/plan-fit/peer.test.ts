import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { addDays, type IsoDate } from '../dates';
import {
  DEFAULT_SHARING,
  MEASUREMENT_LEVELS,
  visibleFacets,
  type SharingPrefs,
} from '../household/visibility';
import { SLOT_ORDER } from '../plan-rules/types';
import { obs, RUNS, START } from '../../test/arbitraries/plan-fit';
import {
  evaluatePlanFit,
  projectPlanFitForPeer,
  type LoggedWeek,
  type PlanFitSignal,
  type PlanFitStatus,
} from './index';

// Synthetic two-person household: A is the subject, B the other member.
const A = 'person-a';
const B = 'person-b';
const at = (n: number): IsoDate => addDays(START, n);

const ALL_SHARED: SharingPrefs = {
  personalMeals: true,
  portions: true,
  plan: true,
  goals: true,
  logs: true,
  supplements: true,
  training: true,
  measurements: 'full',
};

/** A's status from a divergent plan (energy raised) with lunch skipped every week. */
function statusOfA(skipping: boolean): PlanFitStatus {
  const timeline = [obs({ at: START })];
  const logged: LoggedWeek[] = [0, 1, 2, 3].map((n) => ({
    weekStart: at(7 * n),
    slot: 'lunch',
    logged: 5,
    skipped: skipping ? 5 : 0,
  }));
  return evaluatePlanFit({ timeline, logged, today: at(28) });
}

describe('projectPlanFitForPeer (ADR-099, two-person privacy)', () => {
  it("B never gets A's skipped-slot observation, even with goals (and every switch) shared", () => {
    const a = statusOfA(true);
    expect(a.kinds.map((k) => k.kind)).toEqual(['energyBelowEstimate', 'slotOftenSkipped']);
    for (const sharing of [{ ...DEFAULT_SHARING, goals: true }, ALL_SHARED]) {
      const forB = projectPlanFitForPeer(a, visibleFacets(B, A, sharing));
      expect(forB).toEqual({ kinds: [{ kind: 'energyBelowEstimate', since: at(20) }] });
      const json = JSON.stringify(forB);
      expect(json).not.toContain('slotOftenSkipped');
      expect(json).not.toContain('slot');
      expect(json).not.toContain('lunch');
      expect(json).not.toContain('planVersion');
      // Twin run: B's view is byte-identical whether or not A skips the slot.
      expect(
        JSON.stringify(projectPlanFitForPeer(statusOfA(false), visibleFacets(B, A, sharing))),
      ).toBe(json);
    }
  });

  it('B gets nothing without goals shared; A herself sees the full status elsewhere', () => {
    const a = statusOfA(true);
    expect(projectPlanFitForPeer(a, visibleFacets(B, A, DEFAULT_SHARING))).toBeNull();
    expect(
      projectPlanFitForPeer(a, visibleFacets(B, A, { ...ALL_SHARED, goals: false })),
    ).toBeNull();
    expect(projectPlanFitForPeer(a, null as unknown as [])).toBeNull();
  });

  it('property: no sharing combination lets a slot signal, slot or extra field through', () => {
    // Energy/protein signals also carry extra fields (as a future or hostile input might): none may pass.
    const signal: fc.Arbitrary<PlanFitSignal> = fc.oneof(
      fc
        .record({
          kind: fc.constantFrom('energyBelowEstimate' as const, 'proteinBelowEstimate' as const),
          since: fc.integer({ min: 0, max: 200 }).map(at),
          slot: fc.constantFrom(...SLOT_ORDER),
          gapPct: fc.integer({ min: 1, max: 40 }),
          estProteinG: fc.integer({ min: 60, max: 200 }),
        })
        .map((r) => r as unknown as PlanFitSignal),
      fc.record({
        kind: fc.constant('slotOftenSkipped' as const),
        since: fc.integer({ min: 0, max: 200 }).map(at),
        slot: fc.constantFrom(...SLOT_ORDER),
      }),
    );
    const sharing: fc.Arbitrary<SharingPrefs> = fc.record({
      personalMeals: fc.boolean(),
      portions: fc.boolean(),
      plan: fc.boolean(),
      goals: fc.boolean(),
      logs: fc.boolean(),
      supplements: fc.boolean(),
      training: fc.boolean(),
      measurements: fc.constantFrom(...MEASUREMENT_LEVELS),
    });
    fc.assert(
      fc.property(
        fc.array(signal, { maxLength: 6 }),
        fc.integer({ min: 1, max: 99 }),
        sharing,
        (kinds, planVersion, prefs) => {
          const status = { kinds, planVersion, summary: 'extra' } as unknown as PlanFitStatus;
          const forB = projectPlanFitForPeer(status, visibleFacets(B, A, prefs));
          if (!prefs.goals) {
            expect(forB).toBeNull();
            return;
          }
          expect(forB).toEqual({
            kinds: kinds
              .filter((k) => k.kind !== 'slotOftenSkipped')
              .map((k) => ({ kind: k.kind, since: k.since })),
          });
          expect(Object.keys(forB ?? {})).toEqual(['kinds']);
          for (const k of forB?.kinds ?? [])
            expect(Object.keys(k).sort()).toEqual(['kind', 'since']);
          const noSlots = {
            kinds: kinds.filter((k) => k.kind !== 'slotOftenSkipped'),
            planVersion: 1,
          };
          expect(projectPlanFitForPeer(noSlots, visibleFacets(B, A, prefs))).toEqual(forB);
        },
      ),
      { numRuns: RUNS },
    );
  });
});
