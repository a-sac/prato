import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { CatalogEntry } from '../src/foods/types';
import { aggregateDemand } from '../src/grocery/aggregate';
import { GROCERY_BOUNDS } from '../src/grocery/bounds';
import { groceryFoods, validateGroceryContent } from '../src/grocery/content';
import type { GroceryContent } from '../src/grocery/content';

const root = new URL('../../../', import.meta.url);
const read = (p: string): unknown => JSON.parse(readFileSync(new URL(p, root), 'utf8'));
const catalog = read('content/foods/catalog.json') as CatalogEntry[];
const content = read('content/foods/grocery.json') as GroceryContent;

/** Cooked or grilled entries whose weight stays within 20% of the raw one (AC10; fish loses about 23%, so it is flagged): no flag, no `buyAs`. */
const SAME_WEIGHT = new Set([
  'brocolos-cozidos',
  'couve-flor-cozida',
  'feijao-verde-cozido',
  'grelos-cozidos',
  'beterraba-cozida',
  'milho-cozido',
  'ervilhas-cozidas',
]);

describe('content/foods/grocery.json', () => {
  it('covers every catalog id with valid lines', () => {
    expect(validateGroceryContent(content, catalog)).toEqual({ ok: true, errors: [] });
  });
  it('links cooked foods to their raw counterpart', () => {
    expect(content['arroz-cozido']?.buyAs).toEqual({ foodId: 'arroz-cru', factor: 0.4 });
    expect(content['massa-cozida']?.buyAs).toEqual({ foodId: 'massa-crua', factor: 0.4 });
  });
  it('flags every other cooked entry whose weight changes, and only those', () => {
    for (const e of catalog.filter((c) => /cozid|grelhad|^papa-de-/.test(c.id))) {
      const line = content[e.id];
      if (line?.buyAs) {
        expect(line.cookedWeight, e.id).toBeUndefined();
      } else if (SAME_WEIGHT.has(e.id)) {
        expect(line?.cookedWeight, e.id).toBeUndefined();
      } else {
        expect(line?.cookedWeight, e.id).toBe(true);
      }
    }
  });
  it('never gives a cooked-weight line a pack size', () => {
    for (const [id, line] of Object.entries(content)) {
      if (line.cookedWeight) expect(line.packs, id).toBeUndefined();
    }
  });
  it('links porridge to oats and keeps spinach flagged, not clamped', () => {
    expect(content['papa-de-aveia']?.buyAs?.foodId).toBe('flocos-de-aveia');
    expect(content['papa-de-aveia']?.packs).toBeUndefined();
    expect(content['espinafres-cozidos']?.buyAs).toBeUndefined();
    expect(content['espinafres-cozidos']?.cookedWeight).toBe(true);
  });
  it('keeps no buyAs factor at the upper bound (it would silently under-buy)', () => {
    for (const [id, line] of Object.entries(content)) {
      if (!line.buyAs) continue;
      expect(line.buyAs.factor, id).toBeLessThan(GROCERY_BOUNDS.factor.max);
    }
  });
  it('joins name and density from the catalog', () => {
    const foods = groceryFoods(catalog, content);
    expect(foods.size).toBe(catalog.length);
    expect(foods.get('azeite')?.densityGPerMl).toBe(0.91);
    expect(foods.get('arroz-cru')?.name).toBe('Arroz cru');
  });
  it('turns cooked rice into a raw rice pack (ADR-022)', () => {
    const foods = groceryFoods(catalog, content);
    const l = aggregateDemand([{ foodId: 'arroz-cozido', unit: 'g', qty: 500 }], foods, new Map());
    const line = l.lines[0];
    expect(line?.item).toBe('food:arroz-cru');
    expect(line?.need).toBeCloseTo(200);
    expect(line?.packs).toEqual([{ size: 500, count: 1 }]);
    expect(line?.aisle).toBe('dryGoods');
  });
  it('keeps potatoes with the produce, cooked next to raw', () => {
    for (const id of ['batata-crua', 'batata-cozida', 'batata-doce-crua', 'batata-doce-cozida']) {
      expect(content[id]?.aisle, id).toBe('produce');
    }
  });
  it('never under-buys cooked eggs', () => {
    const foods = groceryFoods(catalog, content);
    for (const qty of [6, 7, 12, 13, 18]) {
      const l = aggregateDemand([{ foodId: 'ovo-cozido', unit: 'unit', qty }], foods, new Map());
      expect(l.lines[0]?.buy, String(qty)).toBeGreaterThanOrEqual(qty);
    }
  });
  it('buys eggs in packs of 6 or 12', () => {
    const foods = groceryFoods(catalog, content);
    const l = aggregateDemand([{ foodId: 'ovo-cru', unit: 'unit', qty: 13 }], foods, new Map());
    expect(l.lines[0]?.buy).toBe(18);
  });
});
