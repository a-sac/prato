import { describe, expect, it } from 'vitest';
import { ALLERGENS, CATALOG, FOODS } from '../../test/arbitraries/recipes';
import { SENSITIVITIES } from '../sensitivities';
import { ingredientGrams } from './grams';
import { matchIngredients } from './mapping';
import {
  bankCandidates,
  bankIdOf,
  bankRef,
  bankRefRecipes,
  recipePool,
  toPlannerRecipe,
} from './pool';
import { servingSummary } from './summary';
import { recipeContains, recipeFoods, validateAllergenMap } from './allergens';
import type { RecipeContent } from './types';
import { validateRecipe } from './validate';

const recipe = (over: Partial<RecipeContent> = {}): RecipeContent => ({
  v: 1,
  name: 'Receita sintetica r-001',
  servings: 2,
  meals: ['dinner'],
  totalMinutes: 30,
  activeMinutes: 10,
  effort: 'easy',
  equipment: ['oven'],
  protein: 'redMeat',
  tags: ['packable'],
  ingredients: [
    { key: 'a', name: 'Farinha sintetica', qty: 200, unit: 'g', foodId: 'f-flour' },
    { key: 'b', name: 'Leite sintetico', qty: 100, unit: 'ml', foodId: 'f-milk' },
    { key: 'c', name: 'Molho', qty: 50, unit: 'ml', contains: ['soy', 'gluten'] },
    { key: 'd', name: 'Sal', qty: null, unit: 'g', contains: [] },
  ],
  steps: ['Misturar.'],
  bimby: { steps: ['Bimby.'], totalMinutes: 99, activeMinutes: 99 },
  ...over,
});

describe('ingredientGrams', () => {
  it('converts per unit', () => {
    expect(ingredientGrams({ qty: 5, unit: 'g' })).toBe(5);
    expect(ingredientGrams({ qty: 100, unit: 'ml' })).toBe(100);
    expect(
      ingredientGrams({ qty: 100, unit: 'ml', foodId: 'x' }, { densityGPerMl: 0.9 }),
    ).toBeCloseTo(90);
    expect(ingredientGrams({ qty: 100, unit: 'ml', foodId: 'x' })).toBeUndefined();
    expect(ingredientGrams({ qty: 2, unit: 'unit', gramsEach: 60 })).toBe(120);
    expect(ingredientGrams({ qty: 2, unit: 'unit' })).toBeUndefined();
    expect(ingredientGrams({ qty: null, unit: 'g' })).toBeUndefined();
  });
});

describe('allergens', () => {
  it('derives the sorted union', () => {
    expect(recipeContains(recipe(), FOODS)).toEqual(['gluten', 'soy', 'milk', 'lactose']);
    expect(recipeContains({ ingredients: [] }, FOODS)).toEqual([]);
  });
  it('fails closed when a foodId is not in the foods', () => {
    const r = recipe({
      ingredients: [{ key: 'a', name: 'Camarao', qty: 100, unit: 'g', foodId: 'f-gone' }],
    });
    expect(recipeContains(r, FOODS)).toBeUndefined();
    expect(toPlannerRecipe({ id: 'x', content: r, known: true }, FOODS).contains).toEqual([
      ...SENSITIVITIES,
    ]);
  });
  it('validates the map', () => {
    const cat = CATALOG;
    const full = Object.fromEntries(cat.map((c) => [c.id, []]));
    expect(validateAllergenMap(full, cat).ok).toBe(true);
    expect(validateAllergenMap([], cat).errors[0]?.code).toBe('badShape');
    const bad = { ...full, 'f-x': [], 'f-veg': ['gluten', 'gluten', 'zzz', 3], 'f-oil': 'x' };
    delete (bad as Record<string, unknown>)['f-flour'];
    const got = validateAllergenMap(bad, cat)
      .errors.map((e) => e.code)
      .sort();
    expect(got).toEqual([
      'badShape',
      'duplicate',
      'missingFood',
      'unknownFoodId',
      'unknownValue',
      'unknownValue',
    ]);
  });
  it('builds RecipeFoods in canonical order', () => {
    const f = recipeFoods(CATALOG, { 'f-milk': ['lactose', 'milk'] });
    expect(f.get('f-milk')).toEqual({
      category: 'dairy',
      densityGPerMl: 1.03,
      contains: ['milk', 'lactose'],
    });
    expect(SENSITIVITIES).toHaveLength(15);
  });
});

describe('matchIngredients', () => {
  it('maps by exact normalised name or alias, only when absent and valid', () => {
    const c = recipe({
      ingredients: [
        { key: 'a', name: 'FARINHA sintética', qty: 1, unit: 'g', contains: [] },
        { key: 'b', name: 'Pó branco', qty: 1, unit: 'g', contains: [] },
        { key: 'c', name: 'Duplo', qty: 1, unit: 'g', contains: [] },
        { key: 'd', name: 'Oleo sintetico', qty: 1, unit: 'unit', contains: [] },
        { key: 'e', name: 'Leite sintetico', qty: 1, unit: 'g', foodId: 'f-veg' },
        { key: 'f', name: 'Sal', qty: null, unit: 'g', contains: [] },
        { key: 'g', name: 'Leite sintetico', qty: 5000, unit: 'ml', contains: [] },
      ],
    });
    const { content, coverage } = matchIngredients(c, CATALOG, FOODS);
    expect(content.ingredients.map((i) => i.foodId)).toEqual([
      'f-flour',
      'f-flour',
      undefined,
      undefined,
      'f-veg',
      'f-salt',
      undefined,
    ]);
    expect(coverage).toEqual({
      total: 7,
      mapped: 4,
      unmappedPaths: ['ingredients[2]', 'ingredients[3]', 'ingredients[6]'],
    });
    expect(matchIngredients(content, CATALOG, FOODS).content).toEqual(content);
  });
  it('an unlinkable exact-name match still carries the food allergens, never removes any', () => {
    const milk = FOODS.get('f-milk')?.contains ?? [];
    expect(milk.length).toBeGreaterThan(0);
    const mk = (over: object): RecipeContent =>
      recipe({
        ingredients: [
          { key: 'a', name: 'Leite sintetico', qty: 5000, unit: 'ml', contains: ['soy'], ...over },
          { key: 'b', name: 'Leite sintetico', qty: 1, unit: 'unit', contains: [] },
          { key: 'c', name: 'Leite sintetico', qty: 1, unit: 'ml', contains: [] },
        ],
      });
    const { content } = matchIngredients(mk({}), CATALOG, FOODS);
    for (const ing of content.ingredients.slice(0, 2)) {
      expect(ing.foodId).toBeUndefined();
      for (const s of milk) expect(ing.contains).toContain(s);
    }
    expect(content.ingredients[0]?.contains).toContain('soy');
    expect(recipeContains(content, FOODS)).toEqual(expect.arrayContaining([...milk, 'soy']));
    expect(matchIngredients(content, CATALOG, FOODS).content).toEqual(content);
  });
  it('foodId ingredients contribute food allergens whatever the unit or grams', () => {
    for (const unit of ['g', 'ml', 'unit'] as const) {
      const r = recipe({
        ingredients: [{ key: 'a', name: 'x', qty: 1, unit, foodId: 'f-milk' }],
      });
      expect(recipeContains(r, FOODS)).toEqual(
        expect.arrayContaining([...(FOODS.get('f-milk')?.contains ?? [])]),
      );
    }
  });
});

describe('servingSummary', () => {
  it('sums per serving by category', () => {
    const s = servingSummary(recipe(), FOODS);
    expect(s.gramsByCategory['cereals-tubers']).toBe(100);
    expect(s.gramsByCategory.dairy).toBeCloseTo(51.5);
    expect(s.unverifiedGrams).toBe(25);
    expect(s.qbCount).toBe(1);
  });
});

describe('planner view', () => {
  it('uses the main version and derives tags', () => {
    const p = toPlannerRecipe({ id: 'r-001', content: recipe(), known: true }, FOODS);
    expect(p).toMatchObject({
      id: 'r-001',
      known: true,
      totalMinutes: 30,
      activeMinutes: 10,
      tags: ['packable', 'red-meat'],
    });
    expect(p.ingredients[3]).toEqual({ key: 'd' });
    expect(p.ingredients[1]).toEqual({ key: 'b', foodId: 'f-milk', grams: 103 });
    expect(
      toPlannerRecipe({ id: 'x', content: recipe({ protein: 'none' }), known: false }, FOODS).tags,
    ).toEqual(['packable']);
  });
  it('builds a pool: known flags, bank dedupe, skipped, sorted', () => {
    const r = recipe();
    const out = recipePool(
      {
        household: [
          { id: 'r-003', content: r, bankId: 'b-001' },
          { id: 'r-001', content: { bad: true } },
          { id: 'r-002', content: r, bankId: null },
        ],
        bank: [
          { id: 'b-002', content: r },
          { id: 'b-001', content: r },
          { id: 'b-000', content: 5 },
        ],
      },
      FOODS,
    );
    expect(out.recipes.map((x) => [x.id, x.known])).toEqual([
      ['bank:b-002', false],
      ['r-002', true],
      ['r-003', true],
    ]);
    expect(out.skipped).toBe(2);
    expect(JSON.stringify(out)).not.toContain('bad');
    expect(ALLERGENS).toBeDefined();
  });
  it('an invalid household copy still hides its bank original (AC11) and is reported', () => {
    const out = recipePool(
      {
        household: [{ id: 'r-001', content: { bad: true }, bankId: 'b-001' }],
        bank: [{ id: 'b-001', content: recipe() }],
      },
      FOODS,
    );
    expect(out.recipes).toEqual([]);
    expect(out.skipped).toBe(1);
  });
  it('recipeFoods leaves out a food missing from the map (fail closed)', () => {
    const f = recipeFoods(CATALOG, { 'f-milk': ['milk'] });
    expect(f.has('f-milk')).toBe(true);
    expect(f.has('f-flour')).toBe(false);
    const r = recipe({
      ingredients: [{ key: 'a', name: 'Farinha', qty: 1, unit: 'g', foodId: 'f-flour' }],
    });
    expect(validateRecipe(r, f).errors).toEqual([
      { code: 'unknownFoodId', path: 'ingredients[0].foodId' },
    ]);
  });
});

describe('bank refs (027d)', () => {
  it('AC1 bankRef and bankIdOf round-trip only valid bank ids', () => {
    expect(bankRef('arroz-de-pato')).toBe('bank:arroz-de-pato');
    expect(bankIdOf('bank:arroz-de-pato')).toBe('arroz-de-pato');
    expect(bankIdOf(bankRef('a1'))).toBe('a1');
    for (const bad of [
      '',
      'bank:',
      'bank:Arroz',
      'bank:a--b',
      'bank:-a',
      'bank:a-',
      'bank:a b',
      'bank:a:b',
      `bank:${'a'.repeat(61)}`,
      'BANK:a',
      ' bank:a',
      'arroz-de-pato',
      '3f1c2a7e-8b9d-4c1e-9f00-1234567890ab',
    ])
      expect(bankIdOf(bad)).toBeNull();
    expect(bankIdOf(`bank:${'a'.repeat(60)}`)).toBe('a'.repeat(60));
  });
  it('AC2 bankCandidates drops copied entries (even archived) and live same-name dishes', () => {
    const e = (id: string, name: string) => ({ id, content: { name } });
    const bank = [e('b-1', 'Arroz de Pato'), e('b-2', 'Caldo Verde'), e('b-3', 'Bacalhau à Brás')];
    expect(bankCandidates(bank, [])).toEqual(bank);
    expect(
      bankCandidates(bank, [
        { bankId: 'b-1', nameKey: 'outro', archived: true },
        { bankId: null, nameKey: 'caldo verde', archived: false },
        { bankId: null, nameKey: 'bacalhau a bras', archived: true },
      ]).map((b) => b.id),
    ).toEqual(['b-3']);
    expect(
      bankCandidates(bank, [{ bankId: null, nameKey: 'bacalhau a bras', archived: false }]).map(
        (b) => b.id,
      ),
    ).toEqual(['b-1', 'b-2']);
  });
  it('bankRefRecipes prefers a valid copy, falls back to the bank, skips the rest', () => {
    const r = recipe();
    const quick = recipe({ totalMinutes: 15 });
    const out = bankRefRecipes(
      ['bank:b-2', 'bank:b-1', 'bank:b-1', 'bank:b-3', 'bank:b-4', 'r-001', 'bank:B'],
      new Map([
        ['b-1', r],
        ['b-2', r],
        ['b-4', r],
      ]),
      new Map<string, unknown>([
        ['b-2', quick],
        ['b-4', { bad: true }],
      ]),
      FOODS,
    );
    expect(out.map((x) => [x.id, x.known, x.totalMinutes])).toEqual([
      ['bank:b-1', false, 30],
      ['bank:b-2', false, 15],
      ['bank:b-4', false, 30],
    ]);
  });
});

describe('privacy: no recipe text in derived output', () => {
  const m = (t: string): string => `${t}§`;
  const leaky = (): RecipeContent =>
    recipe({
      name: m('Nome'),
      steps: [m('Passo')],
      notes: m('Nota'),
      source: { label: m('Fonte') },
      ingredients: [
        { key: 'a', name: m('Farinha'), qty: 200, unit: 'g', foodId: 'f-flour' },
        { key: 'b', name: m('Molho'), qty: 50, unit: 'ml', contains: [] },
      ],
    });
  it('matchIngredients, servingSummary, toPlannerRecipe and recipePool carry none', () => {
    const c = leaky();
    expect(JSON.stringify(matchIngredients(c, CATALOG, FOODS).coverage)).not.toContain('§');
    expect(JSON.stringify(servingSummary(c, FOODS))).not.toContain('§');
    expect(
      JSON.stringify(toPlannerRecipe({ id: 'r', content: c, known: true }, FOODS)),
    ).not.toContain('§');
    const bad = { ...c, effort: 'nope' };
    const pool = recipePool(
      { household: [{ id: 'h', content: bad }], bank: [{ id: 'b', content: c }] },
      FOODS,
    );
    expect(JSON.stringify(pool.skipped)).not.toContain('§');
    expect(JSON.stringify(validateRecipe(bad, FOODS))).not.toContain('§');
  });
});
