import { describe, expect, it } from 'vitest';
import { SYNTHETIC_NUTRIENTS } from '../../test/arbitraries/foods';
import { NUTRIENT_KEYS, type ImportedSourceTable, type NutrientKey } from './types';
import { validateCatalog, validateSourceTable } from './validate';

const columns = Object.fromEntries(NUTRIENT_KEYS.map((k) => [k, `col ${k}`])) as Record<
  NutrientKey,
  string
>;
const base = (): ImportedSourceTable => ({
  source: 'ciqual',
  version: '1',
  licence: 'Etalab 2.0',
  attribution: 'Synthetic',
  columns,
  file: { name: 'x.xlsx', sha256: 'a'.repeat(64) },
  rows: [
    { code: '1000', name: 'Aliment A', nutrients: SYNTHETIC_NUTRIENTS },
    { code: '2000', name: 'Aliment B', nutrients: SYNTHETIC_NUTRIENTS },
  ],
});
const codesOf = (t: ImportedSourceTable): string[] =>
  validateSourceTable(t).errors.map((e) => `${e.code}@${e.path}`);
const withRow = (i: number, over: Record<string, unknown>): ImportedSourceTable => {
  const t = base();
  return { ...t, rows: t.rows.map((r, j) => (j === i ? { ...r, ...over } : r)) };
};

describe('validateSourceTable', () => {
  it('accepts a valid table', () => {
    expect(validateSourceTable(base())).toMatchObject({ ok: true, errors: [] });
  });
  it.each(['version', 'licence', 'attribution'] as const)('blank %s', (f) => {
    expect(codesOf({ ...base(), [f]: ' ' })).toEqual([`blank@${f}`]);
  });
  it('badRef', () => {
    expect(codesOf(withRow(0, { code: '0 0' }))).toEqual(['badRef@rows[0].code']);
    expect(codesOf(withRow(0, { code: '0'.repeat(21) }))).toEqual(['badRef@rows[0].code']);
  });
  it('duplicateCode and unsorted', () => {
    expect(codesOf(withRow(1, { code: '1000' }))).toEqual(['duplicateCode@rows[1].code']);
    expect(codesOf(withRow(0, { code: '3000' }))).toEqual(['unsorted@rows[1].code']);
  });
  it('badText and tooLong', () => {
    expect(codesOf(withRow(0, { name: 'a‮b' }))).toEqual(['badText@rows[0].name']);
    expect(codesOf(withRow(0, { name: 'a\nb' }))).toEqual(['badText@rows[0].name']);
    expect(codesOf(withRow(0, { name: 'x'.repeat(201) }))).toEqual(['tooLong@rows[0].name']);
  });
  it('badCensored', () => {
    const z = { ...SYNTHETIC_NUTRIENTS, carbsG: 0, sugarsG: null };
    expect(codesOf(withRow(0, { nutrients: z, censored: { carbsG: 'trace' } }))).toEqual([]);
    expect(codesOf(withRow(0, { nutrients: z, censored: { carbsG: { lt: 0.5 } } }))).toEqual([]);
    for (const c of [{ lt: 0 }, { lt: -1 }, { lt: 101 }, { lt: Number.NaN }]) {
      expect(codesOf(withRow(0, { nutrients: z, censored: { carbsG: c } }))).toEqual([
        'badCensored@rows[0].censored.carbsG',
      ]);
    }
    expect(codesOf(withRow(0, { censored: { carbsG: 'trace' } }))).toEqual([
      'badCensored@rows[0].censored.carbsG',
    ]);
  });
  it('passes nutrient errors through at rows[i].nutrients.*', () => {
    const n = { ...SYNTHETIC_NUTRIENTS, energyKcal: null };
    expect(codesOf(withRow(1, { nutrients: n }))).toEqual([
      'missingRequired@rows[1].nutrients.energyKcal',
    ]);
  });
});

describe('validateCatalog text and refs', () => {
  const entry = (over: Record<string, unknown>): unknown[] => [
    { id: 'a', name: 'Arroz', aliases: [], category: 'other', basis: 'g', refs: {}, ...over },
  ];
  it('badText on name and aliases', () => {
    expect(validateCatalog(entry({ name: 'Ar\nroz' })).errors).toEqual([
      { code: 'badText', path: 'entries[0].name' },
    ]);
    expect(validateCatalog(entry({ aliases: ['a​b'] })).errors).toEqual([
      { code: 'badText', path: 'entries[0].aliases[0]' },
    ]);
  });
  it('badRef and unknownKey on refs', () => {
    expect(validateCatalog(entry({ refs: { ciqual: 'a b' } })).errors).toEqual([
      { code: 'badRef', path: 'entries[0].refs.ciqual' },
    ]);
    expect(validateCatalog(entry({ refs: { nope: '1' } })).errors).toEqual([
      { code: 'unknownKey', path: 'entries[0].refs.nope' },
    ]);
    expect(validateCatalog(entry({ refs: { ciqual: '1000', 'insa-tca': 'A0001' } })).ok).toBe(true);
  });
});
