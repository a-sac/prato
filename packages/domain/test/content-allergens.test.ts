import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { CatalogEntry } from '../src/foods/types';
import { validateAllergenMap } from '../src/recipes/allergens';

const root = new URL('../../../', import.meta.url);
const read = (p: string): unknown => JSON.parse(readFileSync(new URL(p, root), 'utf8'));
const catalog = read('content/foods/catalog.json') as CatalogEntry[];
const map = read('content/foods/allergens.json') as Record<string, string[]>;

describe('content/foods/allergens.json', () => {
  it('covers every catalog id with valid values', () => {
    expect(validateAllergenMap(map, catalog)).toEqual({ ok: true, errors: [] });
  });
  it('tags dairy as milk and lactose unless lactose-free', () => {
    for (const e of catalog.filter(
      (c) =>
        c.category === 'dairy' && /^(leite|iogurte|queijo)/.test(c.id) && !c.id.includes('soja'),
    )) {
      expect(map[e.id]).toContain('milk');
    }
    expect(map['leite-sem-lactose']).not.toContain('lactose');
    expect(map['leite-magro']).toEqual(['milk', 'lactose']);
  });
  it('tags well-known allergens', () => {
    expect(map['camarao-cozido']).toContain('crustaceans');
    expect(map.amendoim).toContain('peanuts');
    expect(map['massa-crua']).toContain('gluten');
    expect(map['ovo-cozido']).toContain('eggs');
  });
});
