import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { CatalogEntry } from '../src/foods/types';
import { validateProductContent } from '../src/grocery/product-content';
import { productIndex, resolveProduct } from '../src/grocery/products';
import type { ProductReferenceEntry } from '../src/grocery/products';

const root = new URL('../../../', import.meta.url);
const read = (p: string): unknown => JSON.parse(readFileSync(new URL(p, root), 'utf8'));
const catalog = read('content/foods/catalog.json') as CatalogEntry[];
const content = read('content/products/reference.json') as { aisle: string }[];

describe('content/products/reference.json', () => {
  it('is complete and valid against the food catalog', () => {
    expect(validateProductContent(content, catalog)).toEqual({ ok: true, errors: [] });
  });
  it('has about 70 to 100 entries across the expected aisles', () => {
    expect(content.length).toBeGreaterThanOrEqual(60);
    expect(content.length).toBeLessThanOrEqual(100);
    const aisles = new Set(content.map((c) => c.aisle));
    for (const a of ['household', 'personalCare', 'drinks', 'dryGoods'])
      expect(aisles.has(a)).toBe(true);
  });
  it('resolves every name and alias to its own entry', () => {
    const reference = content as unknown as ProductReferenceEntry[];
    const index = productIndex({ catalog: [], foods: new Map(), reference, household: [] });
    for (const e of reference) {
      for (const text of [e.name, ...(e.aliases ?? [])]) {
        const r = resolveProduct(index, text);
        expect('existing' in r ? r.existing.name : `new:${text}`).toBe(e.name);
      }
    }
  });
  it('has no Brazilian terms or brand names', () => {
    const text = JSON.stringify(content).toLowerCase();
    for (const w of ['água sanitária', 'achocolatado', 'maizena', 'gilete', 'tampões'])
      expect(text).not.toContain(w);
  });
});
