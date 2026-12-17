import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildFoods } from '../src/foods/build';
import { matchEquivalents } from '../src/foods/mapping';
import {
  EXCHANGE_CATEGORIES,
  type CatalogEntry,
  type ImportedSourceTable,
} from '../src/foods/types';
import { validateCatalog, validateSourceTable } from '../src/foods/validate';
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

describe('content/foods/sources/ciqual-2025.json', () => {
  const ciqual = JSON.parse(
    readFileSync(new URL('content/foods/sources/ciqual-2025.json', root), 'utf8'),
  ) as ImportedSourceTable;

  it('validates with no errors', () => {
    expect(validateSourceTable(ciqual).errors).toEqual([]);
  });
  it('has exactly the codes the catalog references', () => {
    const referenced = [...new Set(catalog.flatMap((e) => (e.refs.ciqual ? [e.refs.ciqual] : [])))];
    expect(ciqual.rows.map((r) => r.code)).toEqual(referenced.sort());
  });
  it('builds foods with nothing invalid and at most 5% missing', () => {
    const { invalid, missing } = buildFoods(catalog, [ciqual]);
    expect(invalid).toEqual([]);
    expect(missing.length / catalog.length).toBeLessThanOrEqual(0.05);
  });
  it('records the raw file sha256 and the attribution', () => {
    expect(ciqual.file.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(ciqual.attribution).toContain('10.57745/RDMHWY');
  });
  it('content/foods holds only the catalog, allergens, grocery reference, the notice and Ciqual tables', () => {
    expect(readdirSync(new URL('content/foods/', root)).sort()).toEqual([
      'NOTICE.md',
      'allergens.json',
      'catalog.json',
      'grocery.json',
      'sources',
    ]);
    for (const f of readdirSync(new URL('content/foods/sources/', root))) {
      expect(f).toMatch(/^ciqual-.*\.json$/);
    }
  });
  it('NOTICE.md quotes the Ciqual attribution and the transformations', () => {
    const notice = readFileSync(new URL('content/foods/NOTICE.md', root), 'utf8');
    for (const needle of [
      'ANSES',
      '10.57745/RDMHWY',
      '2025-11-03',
      'Etalab 2.0',
      'decimal comma',
    ]) {
      expect(notice).toContain(needle);
    }
  });
});
