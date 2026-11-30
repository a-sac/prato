import { describe, expect, it } from 'vitest';
import { DERIVED_PLAN, FOOD_RICE, SYNTHETIC_FOODS } from '../../test/fixtures/synthetic-plan-foods';
import type { Food } from '../foods/types';
import type { PlanRulesContent } from '../plan-rules/types';
import { deriveTargets } from './derive';
import type { DerivedTargets } from './types';

const ok = (
  content: PlanRulesContent,
  foods: readonly Food[] = SYNTHETIC_FOODS,
): DerivedTargets => {
  const r = deriveTargets(content, foods);
  if (!r.ok) throw new Error(`unexpected ${r.error}`);
  return r.value;
};

/** One rest slot of `portions` × a single equivalent of `grams` of a 400 kcal/100 g food. */
const singleSlot = (grams: number, portions = 1): [PlanRulesContent, Food[]] => [
  {
    groups: [{ id: 'g', name: 'G', equivalents: [{ food: 'x', grams, foodId: 'f-dense' }] }],
    slots: [{ kind: 'lunch', dayTypes: ['rest'], exchanges: [{ groupId: 'g', portions }] }],
    daily: { rest: {} },
    rules: [],
  },
  [
    {
      ...FOOD_RICE,
      id: 'f-dense',
      nutrients: { ...FOOD_RICE.nutrients, energyKcal: 400, proteinG: 10, carbsG: 80, fatG: 4 },
    },
  ],
];

describe('deriveTargets on the synthetic fixture', () => {
  const d = ok(DERIVED_PLAN);
  const rest = d.days.rest;

  it('sums portions × profile per slot (AC4), ranges where equivalents differ', () => {
    expect(rest.slots.map((s) => [s.slotIndex, s.kind])).toEqual([
      [0, 'breakfast'],
      [1, 'lunch'],
      [2, 'afternoonSnack'],
    ]);
    expect(rest.slots[0]?.macros.kcal).toEqual({ lo: 350, mid: 355, hi: 360, partial: false });
    expect(rest.slots[0]?.macros.fibreG).toEqual({ lo: 6, mid: 7, hi: 8, partial: false });
    expect(rest.slots[1]?.macros.kcal).toEqual({ lo: 305, mid: 307.5, hi: 310, partial: true });
    expect(rest.slots[1]?.macros.proteinG).toEqual({ lo: 39, mid: 39.5, hi: 40, partial: true });
  });

  it('a notes-only slot has null macros and a warning; the daily skips it as partial (AC5)', () => {
    expect(rest.slots[2]?.macros).toEqual({
      kcal: null,
      proteinG: null,
      carbsG: null,
      fatG: null,
      fibreG: null,
    });
    expect(rest.daily.kcal).toEqual({ lo: 655, mid: 662.5, hi: 670, partial: true });
    expect(rest.daily.fatG).toEqual({ lo: 3, mid: 4.5, hi: 6, partial: true });
    expect(rest.fallback).toBe(false);
  });

  it('training falls back to rest when no slot lists training (AC5)', () => {
    expect(d.days.training).toEqual({ ...rest, dayType: 'training', fallback: true });
    expect(d.days.training.daily.kcal?.lo).toBeGreaterThan(0);
  });

  it('reports coverage, provenance and warnings with paths and codes only (AC3, AC9, AC10)', () => {
    expect(d.coverage).toEqual({
      equivalents: 5,
      resolved: 4,
      unresolvedPaths: ['groups[2].equivalents[1]'],
    });
    expect(d.sources).toEqual([
      { source: 'ciqual', version: '2025' },
      { source: 'insa-tca', version: '6.0' },
    ]);
    // The daily is an undercount (slot 2 is skipped), so no low-kcal warning.
    expect(d.warnings).toEqual([{ code: 'slotWithoutExchanges', path: 'slots[2]' }]);
  });

  it('never writes foodIds back into the plan (AC3)', () => {
    expect(DERIVED_PLAN.groups[0]?.equivalents[1]).toEqual({ food: 'Pão', grams: 50 });
  });
});

describe('deriveTargets examples', () => {
  it('an unknown foodId warns and counts as unresolved (AC3)', () => {
    const [g0, g1, g2] = DERIVED_PLAN.groups;
    if (!g0 || !g1 || !g2) throw new Error('fixture');
    const plan: PlanRulesContent = {
      ...DERIVED_PLAN,
      groups: [g0, g1, { ...g2, equivalents: [{ food: 'Frango', grams: 100, foodId: 'f-nope' }] }],
    };
    const d = ok(plan);
    expect(d.warnings[0]).toEqual({ code: 'unknownFoodId', path: 'groups[2].equivalents[0]' });
    expect(d.coverage.resolved).toBe(3);
    expect(d.days.rest.slots[1]?.macros.kcal).toBeNull();
    expect(d.days.rest.daily.kcal).toBeNull();
    expect(d.days.rest.slots[0]?.macros.kcal).not.toBeNull();
  });

  it('lists distinct source versions, sorted, only for foods actually used (AC10)', () => {
    const old: Food = { ...FOOD_RICE, source: { ...FOOD_RICE.source, version: '2020' } };
    const unused: Food = {
      ...FOOD_RICE,
      id: 'f-unused',
      name: 'Nada',
      source: { source: 'usda-fdc', version: '1', code: '1' },
    };
    const foods = [old, ...SYNTHETIC_FOODS.slice(1), unused];
    expect(ok(DERIVED_PLAN, foods).sources).toEqual([
      { source: 'ciqual', version: '2020' },
      { source: 'ciqual', version: '2025' },
      { source: 'insa-tca', version: '6.0' },
    ]);
  });

  it('uses the first food when an id is duplicated', () => {
    const dup: Food = {
      ...FOOD_RICE,
      name: 'Outro arroz',
      nutrients: { ...FOOD_RICE.nutrients, energyKcal: 900 },
    };
    const a = ok(DERIVED_PLAN, [...SYNTHETIC_FOODS, dup]);
    expect(a.days.rest.slots[0]?.macros.kcal).toEqual(
      ok(DERIVED_PLAN).days.rest.slots[0]?.macros.kcal,
    );
  });

  it('uses training slots when the plan has them', () => {
    const plan: PlanRulesContent = {
      ...DERIVED_PLAN,
      slots: [
        ...DERIVED_PLAN.slots,
        {
          kind: 'postWorkout',
          dayTypes: ['training'],
          exchanges: [{ groupId: 'fruit', portions: 1 }],
        },
      ],
    };
    const t = ok(plan).days.training;
    expect(t.fallback).toBe(false);
    expect(t.slots.map((s) => s.slotIndex)).toEqual([3]);
    expect(t.daily.kcal).toEqual({ lo: 100, mid: 100, hi: 100, partial: false });
  });

  it('a day with no contributing slot is unknown, not 0', () => {
    const plan: PlanRulesContent = { ...DERIVED_PLAN, slots: [] };
    expect(ok(plan).days.rest.daily.kcal).toBeNull();
    expect(ok(plan).days.training.daily.kcal).toBeNull();
  });

  it('warns below 1200 kcal per day only after rounding (AC9)', () => {
    const at = (grams: number) =>
      ok(...singleSlot(grams)).warnings.filter((w) => w.path === 'days.rest.daily.kcal');
    expect(at(300)).toEqual([]); // 1200
    expect(at(299.8)).toEqual([]); // 1199.2 rounds to 1200
    expect(at(299.25)).toEqual([
      {
        code: 'derivedOutsideBounds',
        path: 'days.rest.daily.kcal',
        params: { min: 1195, max: 1195 },
      },
    ]);
  });

  it('a skipped slot never triggers a low daily warning, but the max still applies', () => {
    const withNotesSlot = (grams: number, portions = 1): [PlanRulesContent, Food[]] => {
      const [plan, foods] = singleSlot(grams, portions);
      return [
        { ...plan, slots: [...plan.slots, { kind: 'dinner', dayTypes: ['rest'], exchanges: [] }] },
        foods,
      ];
    };
    const daily = (d: DerivedTargets) =>
      d.warnings.filter((w) => w.path.startsWith('days.rest.daily'));
    const low = ok(...withNotesSlot(50));
    expect(low.days.rest.daily.kcal).toEqual({ lo: 200, mid: 200, hi: 200, partial: true });
    expect(daily(low)).toEqual([]);
    expect(daily(ok(...withNotesSlot(1000, 20)))).toContainEqual({
      code: 'derivedOutsideBounds',
      path: 'days.rest.daily.kcal',
      params: { min: 80000, max: 80000 },
    });
  });

  it('warns for a slot outside PLAN_BOUNDS.slot and keeps the value unclamped (AC9)', () => {
    const d = ok(...singleSlot(1000, 20));
    expect(d.days.rest.slots[0]?.macros.kcal?.hi).toBe(80000);
    expect(d.warnings).toContainEqual({
      code: 'derivedOutsideBounds',
      path: 'days.rest.slots[0].kcal',
      params: { min: 80000, max: 80000 },
    });
    expect(d.warnings).toContainEqual({
      code: 'derivedOutsideBounds',
      path: 'days.rest.daily.kcal',
      params: { min: 80000, max: 80000 },
    });
  });
});

describe('deriveTargets fails closed (AC8)', () => {
  it('rejects an invalid plan with issue paths only', () => {
    const r = deriveTargets({ ...DERIVED_PLAN, tolerance: { pct: 0.5 } }, SYNTHETIC_FOODS);
    expect(r).toEqual({
      ok: false,
      error: 'invalidPlan',
      issues: [{ code: 'outOfBounds', path: 'tolerance.pct', params: { min: 0, max: 0.25 } }],
    });
  });

  it('rejects an invalid referenced food', () => {
    const bad: Food = { ...FOOD_RICE, nutrients: { ...FOOD_RICE.nutrients, proteinG: -1 } };
    const r = deriveTargets(DERIVED_PLAN, [bad, ...SYNTHETIC_FOODS.slice(1)]);
    expect(r).toEqual({
      ok: false,
      error: 'invalidFood',
      issues: [{ code: 'outOfBounds', path: 'foods[0].nutrients.proteinG' }],
    });
  });

  it('ignores foods the plan does not reference', () => {
    const bad: Food = {
      ...FOOD_RICE,
      id: 'f-other',
      name: 'Outro',
      nutrients: { ...FOOD_RICE.nutrients, energyKcal: Number.NaN },
    };
    expect(deriveTargets(DERIVED_PLAN, [...SYNTHETIC_FOODS, bad]).ok).toBe(true);
  });
});
