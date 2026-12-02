import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const dir = new URL('../src/estimates/', import.meta.url);
const sources = readdirSync(dir)
  .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
  .map((f) => ({ f, text: readFileSync(new URL(f, dir), 'utf8') }));

/** AC10: estimates never touch plan versions; they only read plan types and bounds. */
describe('estimates/ authority', () => {
  it('imports from plan-rules/ only types and PLAN_BOUNDS', () => {
    for (const { f, text } of sources) {
      const imports = [...text.matchAll(/import\s+(type\s+)?\{([^}]*)\}\s+from\s+'([^']+)'/g)];
      for (const [, isType, names, from] of imports) {
        if (!from?.includes('plan-rules')) continue;
        expect([`${f}: ${from}`]).toEqual([expect.stringMatching(/plan-rules\/(types|bounds)$/)]);
        if (!isType) expect(names?.trim(), f).toBe('PLAN_BOUNDS');
      }
      expect(text, f).not.toMatch(
        /saveDraft|activateDraft|PlanRulesContent|plan-rules['/]index|from '\.\.\/plan-rules'/,
      );
    }
    expect(sources.length).toBeGreaterThanOrEqual(8);
  });
});
