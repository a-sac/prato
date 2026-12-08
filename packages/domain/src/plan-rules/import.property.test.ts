import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  SYNTHETIC_PLAN,
  deepFreeze,
  toDraftInput,
  validDraftArb,
} from '../../test/arbitraries/plan-rules';
import { IMPORT_ESTIMATE_METHOD, fromDraftInput, type PlanDraftInput } from './import';
import { MACRO_KEYS, type MacroTargets, type PlanRulesContent, type Target } from './types';
import { validatePlanRules } from './validate';

const runs = { numRuns: 200, seed: 2022 };

/** Every target of the content with its path. */
function targetsOf(c: PlanRulesContent): [string, Target][] {
  const of = (m: MacroTargets | undefined, p: string): [string, Target][] =>
    MACRO_KEYS.flatMap((k) => {
      const t = m?.[k];
      return t ? [[`${p}.${k}`, t] as [string, Target]] : [];
    });
  return [
    ...of(c.daily.rest, 'daily.rest'),
    ...of(c.daily.training, 'daily.training'),
    ...c.slots.flatMap((s, i) => of(s.targets, `slots[${String(i)}].targets`)),
  ];
}

/** Every target of the draft input with its path. */
function draftTargetsOf(d: PlanDraftInput) {
  return targetsOf(d as unknown as PlanRulesContent);
}

describe('fromDraftInput (AC4, ADR-037)', () => {
  it('labels printed targets dietitian/confirmed with no method', () => {
    const draft: PlanDraftInput = {
      groups: [],
      slots: [],
      daily: { rest: { kcal: { min: 1800, max: 1800 }, proteinG: { min: 100, max: 120 } } },
      rules: [],
    };
    expect(fromDraftInput(draft).daily.rest).toEqual({
      kcal: { min: 1800, max: 1800, source: 'dietitian', reviewStatus: 'confirmedByDietitian' },
      proteinG: { min: 100, max: 120, source: 'dietitian', reviewStatus: 'confirmedByDietitian' },
    });
  });

  it('labels marked targets estimated/pending, never dietitian', () => {
    const draft: PlanDraftInput = {
      groups: [],
      slots: [],
      daily: { rest: { kcal: { min: 1800, max: 2000, estimated: true } } },
      rules: [],
    };
    expect(fromDraftInput(draft).daily.rest.kcal).toEqual({
      min: 1800,
      max: 2000,
      source: 'estimated',
      reviewStatus: 'pending',
      method: IMPORT_ESTIMATE_METHOD,
    });
    const unmarked = fromDraftInput({ ...draft, daily: { rest: { kcal: { min: 1, max: 2 } } } });
    expect(unmarked.daily.rest.kcal?.source).toBe('dietitian');
    const falsy = { min: 1, max: 2, estimated: false };
    expect(fromDraftInput({ ...draft, daily: { rest: { kcal: falsy } } }).daily.rest.kcal).toEqual({
      min: 1,
      max: 2,
      source: 'dietitian',
      reviewStatus: 'confirmedByDietitian',
    });
  });

  it('a hand-written draft maps to valid content', () => {
    const c = fromDraftInput(toDraftInput(SYNTHETIC_PLAN));
    expect(validatePlanRules(c).ok).toBe(true);
    // A `derived` target is not printed in the plan: it round-trips as estimated, never dietitian.
    expect(c.slots[1]?.targets?.kcal?.source).toBe('estimated');
    expect(c.daily.training?.kcal?.source).toBe('estimated');
  });

  it('P1: labels, copies every number unchanged, never mutates the input', () => {
    fc.assert(
      fc.property(validDraftArb, (draft) => {
        const before = JSON.stringify(draft);
        deepFreeze(draft);
        const c = fromDraftInput(draft);
        expect(JSON.stringify(draft)).toBe(before);
        const out = targetsOf(c);
        const inp = draftTargetsOf(draft);
        expect(out.map(([p]) => p)).toEqual(inp.map(([p]) => p));
        out.forEach(([, t], i) => {
          const src = inp[i]?.[1] as unknown as { min: number; max: number; estimated?: boolean };
          expect([t.min, t.max]).toEqual([src.min, src.max]);
          if (src.estimated) {
            expect(t).toMatchObject({ source: 'estimated', reviewStatus: 'pending' });
            expect(t.method).toBe(IMPORT_ESTIMATE_METHOD);
          } else {
            expect(t.source).toBe('dietitian');
            expect(t.reviewStatus).toBe('confirmedByDietitian');
            expect('method' in t).toBe(false);
          }
        });
        // Stripping the labels again gives the input back: nothing else changed.
        expect(toDraftInput(c)).toEqual(draft);
        expect(validatePlanRules(c).ok).toBe(true);
        expect(JSON.stringify(c)).not.toMatch(/"foodId"|"derived"/);
      }),
      runs,
    );
  });
});
