import { describe, expect, it } from 'vitest';
import { aggregateDemand } from '../src/grocery/aggregate';
import type { Demand } from '../src/grocery/types';
import { foodsFixture } from './arbitraries/grocery';

/** 2 000 demands aggregate well inside the budget (process CPU time, not wall time). */
describe('aggregateDemand performance', () => {
  it('keeps 2 000 demands under 50 ms', () => {
    const many: Demand[] = Array.from({ length: 2000 }, (_, i) => ({
      foodId: i % 2 ? 'f-a' : 'f-d',
      unit: i % 2 ? 'g' : 'unit',
      qty: 1 + (i % 50),
    }));
    const foods = foodsFixture();
    const t0 = process.cpuUsage();
    const l = aggregateDemand(many, foods, new Map());
    const used = process.cpuUsage(t0);
    expect(l.lines).toHaveLength(2);
    expect((used.user + used.system) / 1000).toBeLessThan(50);
  });
});
