import { describe, expect, it } from 'vitest';
import { FOOD_BREAD, FOOD_CHICKEN, FOOD_RICE } from '../../test/fixtures/synthetic-plan-foods';
import type { Food } from '../foods/types';
import { addValues, equivalentMacros, groupPortionProfile, scaleValue } from './compose';

const pt = (x: number) => ({ lo: x, mid: x, hi: x, partial: false });
const byId = (...foods: Food[]) => new Map(foods.map((f) => [f.id, f]));

describe('equivalentMacros (AC1)', () => {
  it('scales per-100 g values to the grams as points, with energyKcal as kcal', () => {
    expect(equivalentMacros(150, FOOD_RICE)).toEqual({
      kcal: pt(195),
      proteinG: pt(4.5),
      carbsG: pt(42),
      fatG: pt(0),
      fibreG: pt(1.5),
    });
  });

  it('keeps an unknown food value as null, never 0', () => {
    const food = { nutrients: { ...FOOD_RICE.nutrients, fibreG: null } };
    expect(equivalentMacros(100, food).fibreG).toBeNull();
    expect(equivalentMacros(100, food).fatG).toEqual(pt(0));
  });
});

describe('groupPortionProfile (AC2)', () => {
  const foods = byId(FOOD_RICE, FOOD_BREAD, FOOD_CHICKEN);

  it('gives per-macro min, unweighted mean and max over resolved equivalents', () => {
    const p = groupPortionProfile(
      {
        equivalents: [
          { food: 'a', grams: 100, foodId: 'f-rice' },
          { food: 'b', grams: 50, foodId: 'f-bread' },
        ],
      },
      foods,
    );
    expect(p.kcal).toEqual({ lo: 125, mid: 127.5, hi: 130, partial: false });
    expect(p.proteinG).toEqual({ lo: 3, mid: 3.5, hi: 4, partial: false });
    expect(p.fatG).toEqual({ lo: 0, mid: 0.5, hi: 1, partial: false });
  });

  it('takes bounds per macro (the lowest-kcal and lowest-protein foods differ)', () => {
    const p = groupPortionProfile(
      {
        equivalents: [
          { food: 'a', grams: 100, foodId: 'f-rice' },
          { food: 'b', grams: 100, foodId: 'f-chicken' },
        ],
      },
      foods,
    );
    expect(p.kcal).toEqual({ lo: 120, mid: 125, hi: 130, partial: false });
    expect(p.proteinG).toEqual({ lo: 3, mid: 13.5, hi: 24, partial: false });
  });

  it('is a point when every equivalent agrees', () => {
    const p = groupPortionProfile(
      { equivalents: [{ food: 'a', grams: 80, foodId: 'f-chicken' }] },
      foods,
    );
    expect(p.kcal).toEqual(pt(96));
  });

  it('marks partial when some equivalents are unresolved, null when none resolve', () => {
    const partial = groupPortionProfile(
      {
        equivalents: [
          { food: 'a', grams: 100, foodId: 'f-rice' },
          { food: 'b', grams: 100 },
          { food: 'c', grams: 100, foodId: 'f-missing' },
        ],
      },
      foods,
    );
    expect(partial.kcal).toEqual({ lo: 130, mid: 130, hi: 130, partial: true });
    const none = groupPortionProfile({ equivalents: [{ food: 'b', grams: 100 }] }, foods);
    expect(none).toEqual({ kcal: null, proteinG: null, carbsG: null, fatG: null, fibreG: null });
  });

  it('treats a null food value as unresolved for that macro only', () => {
    const noFibre = {
      ...FOOD_RICE,
      id: 'f-x',
      nutrients: { ...FOOD_RICE.nutrients, fibreG: null },
    };
    const p = groupPortionProfile(
      {
        equivalents: [
          { food: 'a', grams: 100, foodId: 'f-x' },
          { food: 'b', grams: 100, foodId: 'f-chicken' },
        ],
      },
      byId(noFibre, FOOD_CHICKEN),
    );
    expect(p.fibreG).toEqual({ lo: 0, mid: 0, hi: 0, partial: true });
    expect(p.kcal?.partial).toBe(false);
  });
});

describe('addValues / scaleValue', () => {
  it('adds lo, mid and hi separately and ORs partial', () => {
    expect(addValues(pt(1), { lo: 1, mid: 2, hi: 3, partial: true })).toEqual({
      lo: 2,
      mid: 3,
      hi: 4,
      partial: true,
    });
  });

  it('absorbs null: unknown plus anything is unknown', () => {
    expect(addValues(null, pt(1))).toBeNull();
    expect(addValues(pt(1), null)).toBeNull();
    expect(scaleValue(null, 2)).toBeNull();
  });

  it('scales every bound', () => {
    expect(scaleValue({ lo: 1, mid: 2, hi: 3, partial: true }, 1.5)).toEqual({
      lo: 1.5,
      mid: 3,
      hi: 4.5,
      partial: true,
    });
  });
});
