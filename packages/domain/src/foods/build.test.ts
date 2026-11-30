import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { SYNTHETIC_NUTRIENTS, sourceTableArb } from '../../test/arbitraries/foods';
import { buildFoods } from './build';
import type { CatalogEntry, FoodSourceId, SourceTable } from './types';

const runs = { numRuns: 200, seed: 2021 };
const entry = (id: string, refs: CatalogEntry['refs']): CatalogEntry => ({
  id,
  name: id,
  aliases: [],
  category: 'other',
  basis: 'g',
  refs,
});
const SRC: FoodSourceId[] = ['insa-tca', 'ciqual', 'usda-fdc'];

describe('buildFoods', () => {
  it('P5: each food takes all nutrients from the first table in preference order with its code', () => {
    const codes = ['c1', 'c2', 'c3'];
    fc.assert(
      fc.property(
        fc.tuple(...SRC.map((s) => sourceTableArb(s, codes))),
        fc.array(fc.subarray(SRC), { minLength: 1, maxLength: 3 }),
        fc.nat(),
        (tables, refSets, shift) => {
          const catalog = refSets.map((srcs, i) =>
            entry(`e${String(i)}`, Object.fromEntries(srcs.map((s) => [s, codes[i % 3]]))),
          );
          // present tables in a rotated (non-preference) order
          const rotated = [...tables.slice(shift % 3), ...tables.slice(0, shift % 3)];
          const { foods, missing } = buildFoods(catalog, rotated);
          expect(foods.length + missing.length).toBe(catalog.length);
          for (const f of foods) {
            const entryRefs = catalog.find((c) => c.id === f.id)?.refs ?? {};
            const expected = SRC.find((s) => entryRefs[s] !== undefined);
            expect(f.source.source).toBe(expected);
            const table = tables.find((t) => t.source === expected);
            expect(f.nutrients).toEqual(
              table?.rows.find((r) => r.code === f.source.code)?.nutrients,
            );
          }
          for (const id of missing) expect(catalog.find((c) => c.id === id)?.refs).toBeDefined();
        },
      ),
      runs,
    );
  });

  const table = (
    source: FoodSourceId,
    code: string,
    extra: Partial<SourceTable> = {},
  ): SourceTable => ({
    source,
    version: 'v1',
    licence: 'L',
    attribution: 'A',
    rows: [{ code, nutrients: SYNTHETIC_NUTRIENTS }],
    ...extra,
  });

  it('prefers INSA, labels the source, and reports missing ids', () => {
    const r = buildFoods(
      [entry('a', { 'insa-tca': 'x', ciqual: 'y' }), entry('b', { ciqual: 'zz' }), entry('c', {})],
      [table('ciqual', 'y'), table('insa-tca', 'x')],
    );
    expect(r.foods.map((f) => f.source)).toEqual([
      { source: 'insa-tca', version: 'v1', code: 'x' },
    ]);
    expect(r.missing).toEqual(['b', 'c']);
  });

  it('does not fall through to another source on a partial match', () => {
    const r = buildFoods(
      [entry('a', { 'insa-tca': 'nope', ciqual: 'y' })],
      [table('insa-tca', 'x'), table('ciqual', 'y')],
    );
    expect(r.foods[0]?.source.source).toBe('ciqual');
  });

  it('ignores tables with a blank licence or attribution', () => {
    const r = buildFoods([entry('a', { ciqual: 'y' })], [table('ciqual', 'y', { licence: ' ' })]);
    expect(r.missing).toEqual(['a']);
    const r2 = buildFoods(
      [entry('a', { ciqual: 'y' })],
      [table('ciqual', 'y', { attribution: '' })],
    );
    expect(r2.missing).toEqual(['a']);
  });

  it('revalidates built foods', () => {
    const bad = table('ciqual', 'y', {
      rows: [{ code: 'y', nutrients: { ...SYNTHETIC_NUTRIENTS, proteinG: NaN } }],
    });
    const r = buildFoods([entry('a', { ciqual: 'y' })], [bad]);
    expect(r).toEqual({ foods: [], missing: [], invalid: ['a'] });
  });
});
