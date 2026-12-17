import { describe, expect, it } from 'vitest';
import { aggregateDemand } from '../src/grocery/aggregate';
import type { Demand, GroceryFood } from '../src/grocery/types';
import { foodsFixture } from './arbitraries/grocery';

const cpuMs = (run: () => void): number => {
  const t0 = process.cpuUsage();
  run();
  const u = process.cpuUsage(t0);
  return (u.user + u.system) / 1000;
};

/**
 * Budgets are a generous multiple of a baseline measured in the same process, so coverage
 * instrumentation (which inflates CPU time uniformly) does not make them flaky.
 */
describe('aggregateDemand performance', () => {
  it('keeps 2 000 demands within a multiple of the baseline', () => {
    const many: Demand[] = Array.from({ length: 2000 }, (_, i) => ({
      foodId: i % 2 ? 'f-a' : 'f-d',
      unit: i % 2 ? 'g' : 'unit',
      qty: 1 + (i % 50),
    }));
    const foods = foodsFixture();
    const warm: Demand[] = many.slice(0, 20);
    const base = Math.max(
      cpuMs(() => aggregateDemand(warm, foods, new Map())),
      1,
    );
    let lines = 0;
    const used = cpuMs(() => {
      lines = aggregateDemand(many, foods, new Map()).lines.length;
    });
    expect(lines).toBe(2);
    expect(used).toBeLessThan(base * 200 + 250);
  });

  it('solves many distinct pack items at near-exactMax needs in bounded time', () => {
    const foods = new Map<string, GroceryFood>();
    const demands: Demand[] = [];
    for (let i = 0; i < 8; i++) {
      foods.set('p-' + String(i), {
        name: 'Pack ' + String(i),
        basis: 'g',
        aisle: 'dryGoods',
        packs: [250 + i, 500 + i, 1000 + i, 25_000 - i],
      });
      demands.push({ foodId: 'p-' + String(i), unit: 'g', qty: 199_000 + i });
    }
    let lines = 0;
    const used = cpuMs(() => {
      lines = aggregateDemand(demands, foods, new Map()).lines.length;
    });
    expect(lines).toBe(8);
    expect(used).toBeLessThan(20_000);
  }, 60_000);
});
