import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  NUTRIENT_KEYS,
  validateSourceTable,
  type CatalogEntry,
  type ImportedSourceTable,
} from '@prato/domain';
import { adaptGrid } from './adapt.ts';
import type { Cell, Grid } from './cells.ts';
import { serialiseTable } from './serialise.ts';
import { SOURCES, type SourceConfig } from './sources.ts';

const runs = { numRuns: 200, seed: 2023 };
const entry = (
  id: string,
  refs: CatalogEntry['refs'],
  over: Partial<CatalogEntry> = {},
): CatalogEntry => ({
  id,
  name: id,
  aliases: [],
  category: 'other',
  basis: 'g',
  refs,
  ...over,
});
const codes = (r: { ok: boolean; issues?: readonly { code: string; path: string }[] }): string[] =>
  (r.issues ?? []).map((i) => `${i.code}@${i.path}`);

/** Ciqual layout: headers in row 1, in the file's own spelling (with a line break and slashes). */
const ciqualHeader = (): Cell[] => [
  'alim_code',
  'alim_nom_fr',
  'Energie, N x facteur Jones, avec fibres (kcal\n/100 g)',
  ...NUTRIENT_KEYS.slice(1).map((k) => SOURCES.ciqual.columns[k]),
  'unrelated',
];
const ciqualRow = (code: string | number, name: string, values: readonly Cell[]): Cell[] => [
  code,
  name,
  ...values,
  'x',
];
const cq = (code: string | number, over: Partial<Record<number, Cell>> = {}): Cell[] => {
  const v: Cell[] = [200, 10, 20, 8, 2, 5, 2, 0.5, 200, 50, null];
  for (const [i, c] of Object.entries(over)) v[Number(i)] = c as Cell;
  return ciqualRow(code, `Aliment ${String(code)}`, v);
};
const cqCatalog = (...c: string[]): CatalogEntry[] => c.map((x) => entry(`f${x}`, { ciqual: x }));
const ok = (r: ReturnType<typeof adaptGrid>): ImportedSourceTable => {
  if (!r.ok) throw new Error(codes(r).join(','));
  return r.value;
};

describe('Ciqual layout, golden', () => {
  const grid: Grid = [
    ciqualHeader(),
    ciqualRow(1000, 'Aliment\nsynthétique A', [
      120,
      '4,41',
      'traces',
      '< 0,5',
      1,
      '-',
      0.2,
      0.05,
      20,
      80,
      null,
    ]),
    ciqualRow('2000', 'Aliment synthétique B', [50, 1, 10, 0, 0, 9.5, 0, 0, 0, 88, '']),
    ciqualRow(3000, 'Aliment hors catalogue', ['bad', 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
  ];
  const catalog = [
    entry('b', { ciqual: '2000' }),
    entry('a', { ciqual: '1000' }),
    entry('a-dup', { ciqual: '1000' }),
  ];
  const expected: ImportedSourceTable = {
    source: 'ciqual',
    version: '2025-11-03',
    licence: 'Etalab 2.0',
    attribution: SOURCES.ciqual.attribution,
    file: { name: 'ciqual-2025.xlsx', sha256: SOURCES.ciqual.sha256 },
    columns: SOURCES.ciqual.columns,
    rows: [
      {
        code: '1000',
        name: 'Aliment synthétique A',
        nutrients: {
          energyKcal: 120,
          proteinG: 4.41,
          carbsG: 0,
          fatG: 0,
          fibreG: 1,
          sugarsG: null,
          saturatedFatG: 0.2,
          saltG: 0.05,
          sodiumMg: 20,
          waterG: 80,
          alcoholG: null,
        },
        censored: { carbsG: 'trace', fatG: { lt: 0.5 } },
      },
      {
        code: '2000',
        name: 'Aliment synthétique B',
        nutrients: {
          energyKcal: 50,
          proteinG: 1,
          carbsG: 10,
          fatG: 0,
          fibreG: 0,
          sugarsG: 9.5,
          saturatedFatG: 0,
          saltG: 0,
          sodiumMg: 0,
          waterG: 88,
          alcoholG: null,
        },
      },
    ],
  };
  it('maps, cleans and emits only referenced rows', () => {
    const r = adaptGrid(grid, SOURCES.ciqual, catalog);
    expect(ok(r)).toEqual(expected);
  });
  it('serialises one row per line', () => {
    const out = serialiseTable(ok(adaptGrid(grid, SOURCES.ciqual, catalog)));
    const lines = out.split('\n');
    expect(lines[0]).toBe('{');
    expect(lines.at(-1)).toBe('');
    expect(lines.filter((l) => l.startsWith('    {"code"'))).toHaveLength(2);
    expect(lines.find((l) => l.includes('"code":"1000"'))).toBe(
      '    {"code":"1000","name":"Aliment synthétique A","nutrients":{"energyKcal":120,"proteinG":4.41,"carbsG":0,"fatG":0,"fibreG":1,"sugarsG":null,"saturatedFatG":0.2,"saltG":0.05,"sodiumMg":20,"waterG":80,"alcoholG":null},"censored":{"carbsG":"trace","fatG":{"lt":0.5}}},',
    );
    expect(JSON.parse(out)).toEqual(expected);
  });
});

describe('INSA layout, golden', () => {
  const header: Cell[] = [
    'Cod',
    'Nome do alimento',
    'Nível 1',
    ...NUTRIENT_KEYS.map((k) => SOURCES['insa-tca'].columns[k]),
  ];
  const grid: Grid = [
    ['INSA title row', null],
    header,
    ['A001', 'Alimento sintético', 'Cereais', 100, 2, 20, 1, 3, null, 0.5, 0.1, 40, 70, null],
    ['B002', 'Bebida sintética', 'Bebidas alcoólicas', 70, 0.1, 2.6, 0, 0, 2.6, 0, 0.01, 4, 88, 8],
  ];
  const catalog = [
    entry('food', { 'insa-tca': 'A001' }),
    entry('drink', { 'insa-tca': 'B002' }, { basis: 'ml', densityGPerMl: 0.99 }),
  ];
  it('keeps nulls and converts per-100-ml rows with the density', () => {
    const t = ok(adaptGrid(grid, SOURCES['insa-tca'], catalog));
    expect(t.rows.map((r) => r.code)).toEqual(['A001', 'B002']);
    expect(t.rows[0]).toEqual({
      code: 'A001',
      name: 'Alimento sintético',
      nutrients: {
        energyKcal: 100,
        proteinG: 2,
        carbsG: 20,
        fatG: 1,
        fibreG: 3,
        sugarsG: null,
        saturatedFatG: 0.5,
        saltG: 0.1,
        sodiumMg: 40,
        waterG: 70,
        alcoholG: null,
      },
    });
    expect(t.rows[1]).toEqual({
      code: 'B002',
      name: 'Bebida sintética',
      nutrients: {
        energyKcal: 70.707,
        proteinG: 0.101,
        carbsG: 2.626,
        fatG: 0,
        fibreG: 0,
        sugarsG: 2.626,
        saturatedFatG: 0,
        saltG: 0.01,
        sodiumMg: 4.04,
        waterG: 88.889,
        alcoholG: 8.081,
      },
      fromMlDensity: 0.99,
    });
    expect(serialiseTable(t)).toContain('"fromMlDensity":0.99}');
    expect(t.file.sha256).toBe(SOURCES['insa-tca'].sha256);
  });
  it('needsDensity when the entry has none', () => {
    const r = adaptGrid(grid, SOURCES['insa-tca'], [entry('drink', { 'insa-tca': 'B002' })]);
    expect(codes(r)).toEqual(['needsDensity@B002']);
  });
  it('densityConflict when two entries share a per-100 ml code with different densities', () => {
    const a = entry('drink-a', { 'insa-tca': 'B002' }, { basis: 'ml', densityGPerMl: 0.99 });
    const two = [a, entry('drink-b', { 'insa-tca': 'B002' }, { basis: 'ml', densityGPerMl: 0.95 })];
    expect(codes(adaptGrid(grid, SOURCES['insa-tca'], two))).toEqual(['densityConflict@B002']);
    const same = [
      a,
      entry('drink-c', { 'insa-tca': 'B002' }, { basis: 'ml', densityGPerMl: 0.99 }),
    ];
    expect(adaptGrid(grid, SOURCES['insa-tca'], same).ok).toBe(true);
  });
});

describe('failures stop the import', () => {
  const cfg: SourceConfig = SOURCES.ciqual;
  it('missingSheet', () => {
    expect(codes(adaptGrid(null, cfg, cqCatalog('1')))).toEqual(['missingSheet@sheet']);
  });
  it('missingColumn and duplicateColumn', () => {
    const h = ciqualHeader();
    const missing = [h.filter((c) => c !== 'alim_nom_fr'), cq(1)];
    expect(codes(adaptGrid(missing, cfg, cqCatalog('1')))).toEqual(['missingColumn@columns.name']);
    const dup = [[...h, 'Lipides (g/100 g)'], cq(1)];
    expect(codes(adaptGrid(dup, cfg, cqCatalog('1')))).toEqual(['duplicateColumn@columns.fatG']);
  });
  it('unknownCode and duplicateCode', () => {
    expect(codes(adaptGrid([ciqualHeader(), cq(1)], cfg, cqCatalog('1', '2')))).toEqual([
      'unknownCode@2',
    ]);
    expect(codes(adaptGrid([ciqualHeader(), cq(1), cq(1)], cfg, cqCatalog('1')))).toEqual([
      'duplicateCode@1',
    ]);
  });
  it('badCell at code.key', () => {
    expect(
      codes(adaptGrid([ciqualHeader(), cq(1, { 3: 'abc', 4: -1 })], cfg, cqCatalog('1'))),
    ).toEqual(['badCell@1.fatG', 'badCell@1.fibreG']);
  });
  it('badName', () => {
    const g = [
      ciqualHeader(),
      ciqualRow(1, 'Aliment‮mal', [1, 1, 1, 1, 1, null, null, null, null, null, null]),
    ];
    expect(codes(adaptGrid(g, cfg, cqCatalog('1')))).toEqual(['badName@1']);
  });
  it('validateNutrients errors and censored bounds', () => {
    expect(codes(adaptGrid([ciqualHeader(), cq(1, { 0: null })], cfg, cqCatalog('1')))).toEqual([
      'missingRequired@rows[0].nutrients.energyKcal',
    ]);
    expect(
      codes(adaptGrid([ciqualHeader(), cq(1, { 2: '< 0', 5: null })], cfg, cqCatalog('1'))),
    ).toEqual(['badCensored@rows[0].censored.carbsG']);
  });
  it('warnings never block', () => {
    const r = adaptGrid([ciqualHeader(), cq(1, { 0: 800 })], cfg, cqCatalog('1'));
    expect(r.ok).toBe(true);
    expect(r.warnings.map((w) => w.code)).toEqual(['energyMismatch']);
  });
});

describe('properties', () => {
  const rowsArb = fc
    .uniqueArray(fc.integer({ min: 1, max: 5000 }), { minLength: 1, maxLength: 12 })
    .map((ns) =>
      ns.map((n) => {
        const p = (n % 10) + 1;
        const c = (n % 7) + 1;
        const f = (n % 5) + 1;
        const kcal = 4 * p + 4 * c + 9 * f + 2;
        return cq(`C${String(n)}`, {
          0: kcal,
          1: p,
          2: c,
          3: f,
          5: null,
          6: null,
          7: null,
          8: null,
        });
      }),
    );
  const scenario = fc.tuple(rowsArb, fc.nat(), fc.nat()).chain(([rows]) =>
    fc.record({
      rows: fc.shuffledSubarray(rows, { minLength: rows.length, maxLength: rows.length }),
      sorted: fc.constant(rows),
      extra: fc.array(fc.constantFrom('Z1', 'Z2', 'Z3'), { maxLength: 3 }),
    }),
  );
  const catalogFor = (rows: readonly Cell[][], order: boolean): CatalogEntry[] => {
    const c = rows.map((r) => entry(`id-${String(r[0])}`, { ciqual: String(r[0]) }));
    return order ? c : [...c].reverse();
  };
  it('A1 to A4: order independent, exact codes, valid, censored only at 0', () => {
    fc.assert(
      fc.property(scenario, ({ rows, sorted }) => {
        const a = ok(adaptGrid([ciqualHeader(), ...rows], SOURCES.ciqual, catalogFor(rows, true)));
        const b = ok(
          adaptGrid([ciqualHeader(), ...sorted], SOURCES.ciqual, catalogFor(sorted, false)),
        );
        expect(serialiseTable(a)).toBe(serialiseTable(b));
        expect(a.rows.map((r) => r.code)).toEqual(rows.map((r) => String(r[0])).sort());
        expect(validateSourceTable(a).errors).toEqual([]);
        for (const r of a.rows) {
          for (const k of Object.keys(r.censored ?? {}) as (keyof typeof r.nutrients)[]) {
            expect(r.nutrients[k]).toBe(0);
          }
        }
      }),
      runs,
    );
  });
});
