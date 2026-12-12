import { describe, expect, it } from 'vitest';
import { foodReference } from '../foods/catalog.ts';
import { loadBank, recipeBank } from './bank.ts';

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
