import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { foodProvenance } from './provenance';
import { buildFoods } from './build';
import type { CatalogEntry, Nutrients, RefMatch, SourceTable } from './types';
import { NUTRIENT_KEYS } from './types';

const nutrients = Object.fromEntries(NUTRIENT_KEYS.map((k) => [k, 1])) as unknown as Nutrients;
const table = (source: 'insa-tca' | 'ciqual', code: string): SourceTable => ({
  source,
  version: `${source}-v`,
  licence: 'l',
  attribution: 'a',
  rows: [{ code, nutrients }],
});
const entry = (id: string, refNotes: CatalogEntry['refNotes']): CatalogEntry => ({
  id,
  name: id,
  aliases: [],
  category: 'other',
  basis: 'g',
  refs: { 'insa-tca': 'I', ciqual: 'C' },
  ...(refNotes ? { refNotes } : {}),
});
const note = (match: RefMatch) => ({ match, note: 'média de variedades' });
const tables = [table('ciqual', 'C'), table('insa-tca', 'I')];
const [food] = buildFoods([entry('a', undefined)], tables).foods;

describe('foodProvenance', () => {
  it('reports the chosen source, version and code', () => {
    expect(food && foodProvenance(food)).toEqual({
      source: 'insa-tca',
      version: 'insa-tca-v',
      code: 'I',
      estimate: false,
    });
  });
  it('estimate depends only on the chosen source note', () => {
    const m = fc.constantFrom<RefMatch | undefined>('exact', 'approx', undefined);
    fc.assert(
      fc.property(m, m, (insa, ciq) => {
        const refNotes = {
          ...(insa ? { 'insa-tca': note(insa) } : {}),
          ...(ciq ? { ciqual: note(ciq) } : {}),
        };
        const built = buildFoods([entry('a', refNotes)], tables).foods[0];
        expect(built && foodProvenance(built).estimate).toBe(insa === 'approx');
        const ciqOnly = buildFoods([entry('a', refNotes)], [table('ciqual', 'C')]).foods[0];
        expect(ciqOnly && foodProvenance(ciqOnly).estimate).toBe(ciq === 'approx');
      }),
      { numRuns: 100, seed: 21 },
    );
  });
  it('permuting the catalog never changes which source is chosen', () => {
    const entries = ['a', 'b', 'c', 'd'].map((id, i) =>
      i % 2 === 0 ? entry(id, undefined) : { ...entry(id, undefined), refs: { ciqual: 'C' } },
    );
    const sources = (es: CatalogEntry[]) =>
      Object.fromEntries(buildFoods(es, tables).foods.map((f) => [f.id, f.source.source]));
    fc.assert(
      fc.property(fc.shuffledSubarray(entries, { minLength: 4, maxLength: 4 }), (p) => {
        expect(sources(p)).toEqual(sources(entries));
      }),
      { numRuns: 50, seed: 21 },
    );
  });
});
