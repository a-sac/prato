import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { addDays } from '../dates';
import { deepFreeze, RUNS, START } from '../../test/arbitraries/plan-fit';
import {
  applyPlanFitAction,
  DEFAULT_PLAN_FIT_PREFS,
  PLAN_FIT_ACTIONS,
  PLAN_FIT_KINDS,
  planFitView,
  type PlanFitPrefs,
  type PlanFitStatus,
} from './index';

const energy: PlanFitStatus = {
  kinds: [{ kind: 'energyBelowEstimate', since: '2027-01-10' }],
  planVersion: 2,
};
const none: PlanFitStatus = { kinds: [], planVersion: 2 };
const on = DEFAULT_PLAN_FIT_PREFS;

describe('planFitView (AC7)', () => {
  it('is visible when something is raised and nothing mutes it', () => {
    expect(planFitView(energy, on, START)).toEqual({
      visible: true,
      kinds: ['energyBelowEstimate'],
      since: '2027-01-10',
      muted: null,
    });
    expect(planFitView(none, on, START)).toEqual({
      visible: false,
      kinds: [],
      since: null,
      muted: null,
    });
  });

  it('reports the earliest since and distinct kinds in a stable order', () => {
    const st: PlanFitStatus = {
      kinds: [
        { kind: 'proteinBelowEstimate', since: '2027-02-01' },
        { kind: 'slotOftenSkipped', since: '2027-01-04', slot: 'lunch' },
        { kind: 'slotOftenSkipped', since: '2027-01-11', slot: 'dinner' },
      ],
      planVersion: 1,
    };
    const v = planFitView(st, on, START);
    expect(v.kinds).toEqual(['proteinBelowEstimate', 'slotOftenSkipped']);
    expect(v.since).toBe('2027-01-04');
  });

  it('disabled hides it, even with nothing raised', () => {
    expect(planFitView(energy, { enabled: false, ack: null }, START).muted).toBe('disabled');
    expect(planFitView(none, { enabled: false, ack: null }, START).muted).toBe('disabled');
    expect(planFitView(energy, { enabled: false, ack: null }, START).visible).toBe(false);
  });

  it('snooze runs until day 28', () => {
    const r = applyPlanFitAction(on, 'snooze', { today: START, status: energy });
    expect(r).toEqual({
      ok: true,
      value: { enabled: true, ack: { kind: 'snooze', until: addDays(START, 28) } },
    });
    const prefs = (r as { value: PlanFitPrefs }).value;
    expect(planFitView(energy, prefs, addDays(START, 27)).muted).toBe('snoozed');
    expect(planFitView(energy, prefs, addDays(START, 28))).toMatchObject({
      visible: true,
      muted: null,
    });
  });

  it('reviewed holds until the plan version changes or a new kind appears', () => {
    const r = applyPlanFitAction(on, 'reviewed', { today: START, status: energy });
    expect(r).toEqual({
      ok: true,
      value: {
        enabled: true,
        ack: { kind: 'reviewed', planVersion: 2, kinds: ['energyBelowEstimate'] },
      },
    });
    const prefs = (r as { value: PlanFitPrefs }).value;
    expect(planFitView(energy, prefs, addDays(START, 400)).muted).toBe('reviewed');
    expect(planFitView({ ...energy, planVersion: 3 }, prefs, START).visible).toBe(true);
    const more: PlanFitStatus = {
      kinds: [...energy.kinds, { kind: 'proteinBelowEstimate', since: '2027-01-20' }],
      planVersion: 2,
    };
    expect(planFitView(more, prefs, START).visible).toBe(true);
  });

  it('reviewed with nothing raised returns nothingToAck', () => {
    expect(applyPlanFitAction(on, 'reviewed', { today: START, status: none })).toEqual({
      ok: false,
      error: 'nothingToAck',
    });
    expect(
      applyPlanFitAction(on, 'reviewed', {
        today: START,
        status: { kinds: energy.kinds, planVersion: null },
      }),
    ).toEqual({ ok: false, error: 'nothingToAck' });
  });

  it('enable and disable flip the switch and keep the ack', () => {
    const ack = { kind: 'snooze', until: '2027-03-01' } as const;
    expect(
      applyPlanFitAction({ enabled: true, ack }, 'disable', { today: START, status: none }),
    ).toEqual({
      ok: true,
      value: { enabled: false, ack },
    });
    expect(
      applyPlanFitAction({ enabled: false, ack }, 'enable', { today: START, status: none }),
    ).toEqual({
      ok: true,
      value: { enabled: true, ack },
    });
  });
});

describe('F8 mute properties', () => {
  const kindArb = fc.subarray([...PLAN_FIT_KINDS]);
  const statusArb = fc.record({
    kinds: kindArb.map((ks) => ks.map((kind) => ({ kind, since: START }))),
    planVersion: fc.option(fc.integer({ min: 1, max: 3 }), { nil: null }),
  });

  it('a reviewed card re-shows for a new kind or plan version; never visible when disabled', () => {
    fc.assert(
      fc.property(
        statusArb,
        statusArb,
        fc.array(fc.constantFrom(...PLAN_FIT_ACTIONS), { maxLength: 5 }),
        fc.integer({ min: 0, max: 60 }),
        (s1, s2, actions, dt) => {
          let prefs: PlanFitPrefs = deepFreeze(DEFAULT_PLAN_FIT_PREFS);
          for (const a of actions) {
            const r = applyPlanFitAction(prefs, a, { today: START, status: deepFreeze(s1) });
            if (r.ok) prefs = deepFreeze(r.value);
            else expect(a).toBe('reviewed');
          }
          const today = addDays(START, dt);
          const v = planFitView(s2, prefs, today);
          if (!prefs.enabled) expect(v.visible).toBe(false);
          expect(v.visible).toBe(v.kinds.length > 0 && v.muted === null);
          const ack = prefs.ack;
          if (prefs.enabled && ack?.kind === 'reviewed') {
            const newKind = v.kinds.some((k) => !ack.kinds.includes(k));
            if (v.kinds.length > 0 && (newKind || ack.planVersion !== s2.planVersion))
              expect(v.visible).toBe(true);
          }
          if (prefs.enabled && ack?.kind === 'snooze' && v.kinds.length > 0)
            expect(v.visible).toBe(today >= ack.until);
        },
      ),
      { numRuns: RUNS, seed: 8 },
    );
  });
});
