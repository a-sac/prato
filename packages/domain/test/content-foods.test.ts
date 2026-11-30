import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { matchEquivalents } from '../src/foods/mapping';
import { EXCHANGE_CATEGORIES, type CatalogEntry } from '../src/foods/types';
import { validateCatalog } from '../src/foods/validate';
import { SYNTHETIC_GROUPS } from './fixtures/synthetic-exchange-lists';

const root = new URL('../../../', import.meta.url);
const catalog = JSON.parse(
  readFileSync(new URL('content/foods/catalog.json', root), 'utf8'),
) as CatalogEntry[];

describe('content/foods/catalog.json', () => {
  it('validates with no errors', () => {
    expect(validateCatalog(catalog).errors).toEqual([]);
  });
  it('has at least 5 foods per category except other', () => {
    for (const c of EXCHANGE_CATEGORIES.filter((c) => c !== 'other')) {
      expect(catalog.filter((e) => e.category === c).length).toBeGreaterThanOrEqual(5);
    }
  });
  it('carries no nutrient values', () => {
    for (const e of catalog) expect(Object.keys(e)).not.toContain('nutrients');
  });
  it('maps the synthetic exchange lists at >= 95%', () => {
    const { coverage } = matchEquivalents(SYNTHETIC_GROUPS, catalog);
    expect(coverage.mapped / coverage.total).toBeGreaterThanOrEqual(0.95);
  });
  it('.gitignore ignores /.cache/', () => {
    const lines = readFileSync(new URL('.gitignore', root), 'utf8').split('\n');
    expect(lines).toContain('/.cache/');
  });
});
