import { describe, expect, it } from 'vitest';
import { mealCells } from '../src/planner/cells';
import { eligible, prepareEaters } from '../src/planner/eligible';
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
