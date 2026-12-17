import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { ALLERGENS, CATALOG } from '../../test/arbitraries/recipes';
import { recipeFoods } from '../recipes/allergens';
import { SENSITIVITIES } from '../sensitivities';
import { uniqueHit, buildNameIndex } from './mapping';
import { catalogFood, catalogMatch, foodSuggestIndex, matchTier, suggestFoods } from './suggest';

const cfg = { numRuns: 200, seed: 26 };
const index = foodSuggestIndex(CATALOG, ALLERGENS);
const nameIndex = buildNameIndex(CATALOG);
const foods = recipeFoods(CATALOG, ALLERGENS);
const queries = fc.oneof(
  fc.string({ maxLength: 8 }),
  fc
    .constantFrom(...CATALOG.map((c) => c.name))
    .chain((n) => fc.nat(n.length).map((k) => n.slice(0, k))),
);

describe('suggestFoods (026h)', () => {
  it('offers only names the server links to exactly that food', () => {
    fc.assert(
      fc.property(queries, (q) => {
        for (const s of suggestFoods(index, q)) {
          expect(uniqueHit(nameIndex, s.name)).toBe(s.id);
        }
      }),
      cfg,
    );
  });

  it('is bounded, distinct and a subset of the catalog', () => {
    const ids = new Set(CATALOG.map((c) => c.id));
    fc.assert(
      fc.property(queries, fc.integer({ min: 0, max: 10 }), (q, limit) => {
        const out = suggestFoods(index, q, limit);
        expect(out.length).toBeLessThanOrEqual(limit);
        expect(new Set(out.map((s) => s.id)).size).toBe(out.length);
        for (const s of out) expect(ids.has(s.id)).toBe(true);
      }),
      cfg,
    );
  });

  it('is invariant under case and accents of the query', () => {
    fc.assert(
      fc.property(queries, (q) => {
        const folded = q.normalize('NFD').toUpperCase();
        expect(suggestFoods(index, folded)).toEqual(suggestFoods(index, q));
      }),
      cfg,
    );
  });

  it('ranks an exact match first', () => {
    for (const s of index.candidates) {
      expect(suggestFoods(index, s.name)[0]?.id).toBe(s.id);
    }
  });

  it('shares one tier ladder with matchTier, an exact alias counting as exact', () => {
    expect(matchTier('farinha', ['farinha', 'po branco'], 'po branco')).toBe(0);
    expect(matchTier('farinha', ['farinha', 'po branco'], 'far')).toBe(1);
    expect(matchTier('farinha', ['farinha', 'po branco'], 'bran')).toBe(2);
    expect(matchTier('farinha', ['farinha', 'po branco'], 'xx')).toBeUndefined();
    expect(suggestFoods(index, 'pó branco')[0]?.id).toBe('f-flour');
  });

  it('carries the allergens of recipeFoods, in SENSITIVITIES order', () => {
    for (const s of index.candidates) {
      expect(s.contains).toEqual(foods.get(s.id)?.contains);
      expect(s.contains).toEqual(SENSITIVITIES.filter((x) => s.contains.includes(x)));
    }
  });

  it('needs at least two characters and offers nothing for an ambiguous name', () => {
    expect(suggestFoods(index, 'f')).toEqual([]);
    expect(suggestFoods(index, ' ')).toEqual([]);
    expect(suggestFoods(index, 'duplo')).toEqual([]);
  });

  it('matches a word prefix and an alias, ranked after name prefixes', () => {
    expect(suggestFoods(index, 'sinteti').map((s) => s.id)).toContain('f-flour');
    expect(suggestFoods(index, 'po bra').map((s) => s.id)).toEqual(['f-flour']);
    expect(suggestFoods(index, 'Sal')[0]?.id).toBe('f-salt');
  });

  it('catalogMatch and catalogFood find offered foods only', () => {
    expect(catalogMatch(index, 'LEITE sintético')?.id).toBe('f-milk');
    expect(catalogMatch(index, 'pó branco')?.id).toBe('f-flour');
    expect(catalogMatch(index, 'duplo')).toBeUndefined();
    expect(catalogMatch(index, 'nada')).toBeUndefined();
    expect(catalogFood(index, 'f-oil')?.name).toBe('Oleo sintetico');
    expect(catalogFood(index, 'zzz')).toBeUndefined();
  });

  it('leaves out foods missing from the allergen map (fail closed)', () => {
    const partial = foodSuggestIndex(CATALOG, {});
    expect(partial.candidates).toEqual([]);
    expect(catalogMatch(partial, 'Leite sintetico')).toBeUndefined();
  });
});
