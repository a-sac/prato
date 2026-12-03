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
  it('tags every milk entry with lactose unless its id says lactose-free', () => {
    for (const [id, list] of Object.entries(map)) {
      if (list.includes('milk') && !id.includes('sem-lactose'))
        expect(list, id).toContain('lactose');
    }
  });
  it('tags processed foods conservatively', () => {
    const has = (id: string, ...v: string[]): void => {
      for (const x of v) expect(map[id], id).toContain(x);
    };
    has('margarina', 'milk', 'lactose');
    has('chocolate-negro', 'milk', 'lactose');
    has('fiambre-de-peru', 'milk', 'lactose', 'soy');
    has('fiambre-de-frango', 'milk', 'lactose', 'soy');
    has('chourico', 'milk', 'soy');
    has('presunto', 'milk', 'soy');
    has('caldo-de-legumes', 'gluten', 'celery', 'milk', 'soy');
    has('cereais-de-pequeno-almoco', 'gluten', 'milk', 'nuts', 'soy');
    has('papa-de-aveia', 'gluten', 'milk', 'lactose');
    has('salsichas-de-frango', 'gluten', 'soy', 'milk', 'lactose');
    has('ketchup', 'celery');
    has('pao-de-forma', 'milk');
    has('ameixa-seca', 'sulphites');
    has('coco-ralado', 'sulphites');
  });
});
