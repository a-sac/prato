import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { deepFreeze } from '../../test/arbitraries/plan-rules';
import { matchEquivalents } from './mapping';

const runs = { numRuns: 200, seed: 2021 };
const catalog = [
  { id: 'arroz', name: 'Arroz cozido', aliases: ['arroz'] },
  { id: 'pao', name: 'Pão', aliases: [] },
  { id: 'amb-1', name: 'Ambíguo', aliases: [] },
  { id: 'amb-2', name: 'ambiguo', aliases: [] },
];
const textArb = fc.oneof(
  fc.constantFrom('Arroz cozido', 'ARROZ', 'pao', 'Pão', 'Ambíguo', 'Desconhecido', ''),
  fc.string().map((s) => `§${s}`),
);
const groupsArb = fc.array(
  fc.record({
    id: fc.uuid(),
    name: fc.string(),
    equivalents: fc.array(
      fc.record(
        {
          food: textArb,
          grams: fc.integer({ min: 1, max: 500 }),
          measure: fc.string(),
          foodId: fc.constantFrom('arroz', 'ghost'),
        },
        { requiredKeys: ['food', 'grams'] },
      ),
      { maxLength: 5 },
    ),
  }),
  { maxLength: 4 },
);
const stripIds = (groups: readonly { equivalents: readonly object[] }[]): unknown =>
  groups.map((g) => ({
    ...g,
    equivalents: g.equivalents.map((e) => {
      const copy: Record<string, unknown> = { ...e };
      delete copy.foodId;
      return copy;
    }),
  }));

describe('matchEquivalents', () => {
  it('maps by normalised exact name or alias, only when unique', () => {
    const r = matchEquivalents(
      [
        {
          id: 'g',
          equivalents: [{ food: 'ARROZ' }, { food: 'pao' }, { food: 'ambiguo' }, { food: 'x' }],
        },
      ],
      catalog,
    );
    expect(r.groups[0]?.equivalents.map((e) => (e as { foodId?: string }).foodId)).toEqual([
      'arroz',
      'pao',
      undefined,
      undefined,
    ]);
    expect(r.coverage).toEqual({
      total: 4,
      mapped: 2,
      unmappedPaths: ['groups[0].equivalents[2]', 'groups[0].equivalents[3]'],
    });
  });

  it('keeps a known foodId and reports an unknown one without changing it', () => {
    const r = matchEquivalents(
      [
        {
          id: 'g',
          equivalents: [
            { food: 'x', foodId: 'pao' },
            { food: 'Pão', foodId: 'ghost' },
          ],
        },
      ],
      catalog,
    );
    expect(r.groups[0]?.equivalents.map((e) => (e as { foodId?: string }).foodId)).toEqual([
      'pao',
      'ghost',
    ]);
    expect(r.issues).toEqual([{ code: 'unknownFoodId', path: 'groups[0].equivalents[1]' }]);
    expect(r.coverage.mapped).toBe(1);
  });

  it('P4: preserves the plan, partitions coverage, idempotent, deterministic, safe on frozen input', () => {
    fc.assert(
      fc.property(groupsArb, (groups) => {
        const frozen = deepFreeze(JSON.parse(JSON.stringify(groups)) as typeof groups);
        const r = matchEquivalents(frozen, catalog);
        expect(stripIds(r.groups)).toEqual(stripIds(groups));
        expect(r.coverage.mapped + r.coverage.unmappedPaths.length).toBe(r.coverage.total);
        const again = matchEquivalents(r.groups, catalog);
        expect(again.groups).toEqual(r.groups);
        expect(again.coverage).toEqual(r.coverage);
        expect(matchEquivalents(frozen, catalog)).toEqual(r);
        const json = JSON.stringify({ issues: r.issues, coverage: r.coverage });
        expect(json).not.toContain('§');
      }),
      runs,
    );
  });
});
