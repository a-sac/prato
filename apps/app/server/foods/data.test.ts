import { NUTRIENT_KEYS, type ImportedSourceTable } from '@prato/domain';
import { describe, expect, it } from 'vitest';
import { INSA_ATTRIBUTION, INSA_SHA256, INSA_VERSION } from '../../scripts/foods/insa-build.ts';
import { createApp } from '../app.ts';
import { createFoodData } from './data.ts';
import { insaTable } from './insa-bundled.ts';

const columns = Object.fromEntries(
  NUTRIENT_KEYS.map((k) => [k, k]),
) as ImportedSourceTable['columns'];
const nutrients = Object.fromEntries(
  NUTRIENT_KEYS.map((k) => [k, 1]),
) as ImportedSourceTable['rows'][number]['nutrients'];
const table = (over: Partial<ImportedSourceTable> = {}): ImportedSourceTable => ({
  source: 'insa-tca',
  version: INSA_VERSION,
  licence: 'terms',
  attribution: INSA_ATTRIBUTION,
  file: { name: 'x.xlsx', sha256: INSA_SHA256 },
  columns,
  rows: [{ code: 'Z1', name: 'Sintético', nutrients }],
  ...over,
});

describe('createFoodData', () => {
  it('bundles no INSA table by default', () => {
    expect(insaTable).toBeNull();
  });
  it('without INSA, every food comes from Ciqual', () => {
    const d = createFoodData(null);
    expect(d.versions['insa-tca']).toBeNull();
    expect(d.foods.length).toBeGreaterThan(0);
    expect(d.foods.every((f) => f.source.source === 'ciqual')).toBe(true);
    const first = d.foods[0];
    expect(first && d.byId(first.id)).toBe(first);
    expect(d.byId('nope')).toBeUndefined();
  });
  it('reports the INSA version when a valid table is loaded', () => {
    expect(createFoodData(table()).versions['insa-tca']).toBe(INSA_VERSION);
  });
  it('throws on a wrong version', () => {
    expect(() => createFoodData(table({ version: '0.0' }))).toThrow(/pinned/);
  });
  it('throws on the wrong source', () => {
    expect(() => createFoodData(table({ source: 'ciqual' }))).toThrow();
  });
  it('throws on an invalid table', () => {
    expect(() => createFoodData(table({ licence: '' }))).toThrow(/invalid/);
  });
});

describe('/api/health foods', () => {
  it('carries versions only, in both modes', async () => {
    for (const insa of [null, table()]) {
      const app = createApp({ commit: 'x', foods: createFoodData(insa), db: null, auth: null });
      const body = (await (await app.request('/api/health')).json()) as { foods: unknown };
      expect(body.foods).toEqual({
        'insa-tca': insa ? INSA_VERSION : null,
        ciqual: '2025-11-03',
      });
    }
  });
});
