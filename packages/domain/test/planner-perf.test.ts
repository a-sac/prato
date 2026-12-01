import { describe, expect, it } from 'vitest';
import { mealCells } from '../src/planner/cells';
import { eligible, prepareEaters } from '../src/planner/eligible';
import { generateWeek } from '../src/planner/generate';
import type { PlanRulesContent } from '../src/plan-rules/types';
import { days, eater, input, PLAN, recipe } from './arbitraries/planner';

/**
 * Arch-4: eligibility over a full worst-case pool stays well inside the planner's budget. Measured
 * in process CPU time (not wall time), so a busy machine does not make it flaky.
 */
describe('eligible performance', () => {
  it('1000 recipes x 60 ingredients, 2 eaters with plans, 21 cells: under 300 ms of CPU', () => {
    const foods = ['f-rice', 'f-fish', 'f-oil', 'f-veg', 'f-chicken', 'f-potato', 'f-salt'];
    const recipes = Array.from({ length: 1000 }, (_, i) =>
      recipe(`r-${String(i)}`, {
        totalMinutes: 10 + (i % 15),
        ingredients: Array.from({ length: 60 }, (_, j) => ({
          key: `k${String(j)}`,
          foodId: foods[(i + j) % foods.length] ?? 'f-rice',
          grams: 1 + ((i * 7 + j * 3) % 20),
        })),
      }),
    );
    // Each day: m-a lunches at home alone, m-b takes a lunch box, both dine: 21 cells.
    const inp = input({
      days: days(['m-a', 'm-b'], () => ({ lunch: { diners: ['m-a'], lunchboxes: ['m-b'] } })),
      eaters: [
        eater('m-a', { rules: PLAN }),
        eater('m-b', {
          rules: PLAN,
          sensitivities: [{ id: 'milk', level: 'allergy' }],
          excludedFoodIds: ['f-cheese'],
        }),
      ],
      recipes,
    });
    const cells = mealCells(inp.days);
    expect(cells).toHaveLength(21);
    const t0 = process.cpuUsage();
    const prepared = prepareEaters(inp);
    let ok = 0;
    for (const cell of cells)
      for (const r of recipes) if (eligible(r, cell, prepared, inp.household).ok) ok += 1;
    const used = process.cpuUsage(t0);
    const ms = (used.user + used.system) / 1000;
    expect(ok).toBeGreaterThan(0);
    expect(ms).toBeLessThan(300);
  });
});

/** PLAN plus four personal slots (030b), so G8 also times personal planning. */
const PLAN_PERSONAL: PlanRulesContent = {
  ...PLAN,
  slots: [
    ...PLAN.slots,
    ...(['breakfast', 'midMorning', 'afternoonSnack', 'supper'] as const).map((kind) => ({
      kind,
      dayTypes: ['rest' as const, 'training' as const],
      exchanges: [
        { groupId: 'cereais', portions: 1 },
        { groupId: 'proteina', portions: 0.5 },
      ],
    })),
  ],
};

describe('generateWeek performance (G8)', () => {
  it('a max-size input generates in under 500 ms of CPU (median of 5)', () => {
    const foods = ['f-rice', 'f-fish', 'f-oil', 'f-veg', 'f-chicken', 'f-potato', 'f-salt'];
    const proteins = ['fish', 'poultry', 'eggs', 'redMeat', 'pork', 'legumes', 'none'] as const;
    const recipes = Array.from({ length: 1000 }, (_, i) =>
      recipe(`r-${String(i).padStart(4, '0')}`, {
        known: i % 5 !== 0,
        protein: proteins[i % proteins.length] ?? 'none',
        totalMinutes: 10 + (i % 10),
        tags: [
          'packable',
          ...(i % 3 === 0 ? ['pasta'] : []),
          ...(i % 4 === 1 ? ['breakfast'] : i % 4 === 2 ? ['snack'] : []),
        ],
        ingredients: Array.from({ length: 60 }, (_, j) => ({
          key: `k${String(j)}`,
          foodId: foods[(i + j) % foods.length] ?? 'f-rice',
          grams: 1 + ((i * 7 + j * 3) % 20),
        })),
      }),
    );
    const inp = input({
      days: days(['m-a', 'm-b'], () => ({ lunch: { diners: ['m-a'], lunchboxes: ['m-b'] } })),
      eaters: [
        eater('m-a', { rules: PLAN_PERSONAL }),
        eater('m-b', {
          rules: PLAN_PERSONAL,
          sensitivities: [{ id: 'milk', level: 'smallOk' }],
          excludedFoodIds: ['f-cheese'],
        }),
      ],
      recipes,
      recent: Array.from({ length: 200 }, (_, i) => ({
        recipeId: `r-${String(i * 5).padStart(4, '0')}`,
        date: '2027-01-01',
      })),
      affinity: Object.fromEntries(recipes.slice(0, 300).map((r, i) => [r.id, (i % 10) / 10])),
    });
    const times: number[] = [];
    for (let k = 0; k < 5; k += 1) {
      const t0 = process.cpuUsage();
      const r = generateWeek(inp);
      const used = process.cpuUsage(t0);
      expect(r.ok).toBe(true);
      if (r.ok) expect(r.value.personal['m-a']?.meals).toHaveLength(28);
      times.push((used.user + used.system) / 1000);
    }
    times.sort((a, b) => a - b);
    expect(times[2]).toBeLessThan(500);
  });
});
