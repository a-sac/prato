import { toPlannerRecipe } from '@prato/domain';
import { describe, expect, it } from 'vitest';
import { foodReference } from '../foods/catalog.ts';
import { loadBank, prepareBank, preparedBank, recipeBank } from './bank.ts';

describe('recipe bank loader (spec 027 AC9)', () => {
  const { foods } = foodReference();

  it('loads the committed bank: 140–160 entries indexed by id', () => {
    const bank = recipeBank();
    expect(bank.size).toBeGreaterThanOrEqual(140);
    expect(bank.size).toBeLessThanOrEqual(160);
  });

  it('fails loudly on invalid bank content instead of serving partial data', () => {
    const [first] = [...recipeBank().values()];
    const broken = { id: 'broken', content: { ...first?.content, servings: -1 } };
    expect(() => loadBank([first, broken], foods)).toThrow('recipe_bank_invalid');
    expect(() => loadBank('not a bank', foods)).toThrow('recipe_bank_invalid');
  });
});

describe('prepared bank for the planner (spec 027d/027e)', () => {
  const ref = foodReference();

  it('every committed entry prepares, keyed by bank id, and plans exactly like its content', () => {
    const bank = recipeBank(ref);
    const prepared = preparedBank(ref);
    expect([...prepared.keys()]).toEqual([...bank.keys()]);
    for (const [id, entry] of bank) {
      const p = prepared.get(id);
      expect(p?.ok).toBe(true);
      if (!p) continue;
      expect(toPlannerRecipe({ id, content: p.content, known: false }, ref.foods)).toEqual(
        toPlannerRecipe({ id, content: entry.content, known: false }, ref.foods),
      );
    }
    expect(preparedBank(ref)).toBe(prepared);
  });

  it('fails loudly when an entry does not prepare', () => {
    const [first] = [...recipeBank(ref).values()];
    if (!first) throw new Error('empty bank');
    const broken = new Map([[first.id, { ...first, content: { ...first.content, steps: [] } }]]);
    expect(() => prepareBank(broken, ref)).toThrow('recipe_bank_unprepared');
  });
});
