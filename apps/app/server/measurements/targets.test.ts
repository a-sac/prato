import { describe, expect, it } from 'vitest';
import {
  DERIVED_PLAN,
  SYNTHETIC_FOODS,
} from '../../../../packages/domain/test/fixtures/synthetic-plan-foods.ts';
import { nutritionFoods } from '../foods/catalog.ts';
import { planTargets } from './targets.ts';

// Spec 025b2 targets card: plan values as-is next to derived ones (025a), synthetic data only.

describe('planTargets', () => {
  it('pairs the plan target with the derived one and leaves out a missing plan value', () => {
    const v = planTargets(DERIVED_PLAN, SYNTHETIC_FOODS);
    if (!v.plan) throw new Error('expected a plan');
    expect(v.days.rest.kcal.plan).toEqual(DERIVED_PLAN.daily.rest.kcal);
    expect(v.days.rest.kcal.derived?.source).toBe('derived');
    expect(v.days.rest.proteinG.plan).toBeNull();
    expect(v.days.rest.proteinG.derived?.source).toBe('derived');
    // Rest-only slots and no training targets: no training column.
    expect(v.days.training).toBeUndefined();
  });

  it('fails closed to the plan values only when a food is invalid', () => {
    const broken = SYNTHETIC_FOODS.map((f) => ({
      ...f,
      nutrients: { ...f.nutrients, energyKcal: -1 },
    }));
    const v = planTargets(DERIVED_PLAN, broken);
    if (!v.plan) throw new Error('expected a plan');
    expect(v.days.rest.kcal).toEqual({
      plan: DERIVED_PLAN.daily.rest.kcal,
      derived: null,
      derivedPartial: false,
    });
    expect(v.days.rest.proteinG).toEqual({ plan: null, derived: null, derivedPartial: false });
  });

  it('builds nutrient foods from the committed catalog and sources', () => {
    const foods = nutritionFoods();
    expect(foods.length).toBeGreaterThan(0);
    expect(foods.every((f) => f.nutrients.energyKcal !== null)).toBe(true);
  });
});
