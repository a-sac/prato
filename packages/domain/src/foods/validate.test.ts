import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { SYNTHETIC_NUTRIENTS, validFoodTableArb } from '../../test/arbitraries/foods';
import { at, copy, set, type Doc } from '../../test/paths';
import type { CatalogEntry, FoodTable, Nutrients } from './types';
import { validateCatalog, validateFoodTable, validateNutrients } from './validate';

const runs = { numRuns: 200, seed: 2021 };
const N = SYNTHETIC_NUTRIENTS;
const nut = (over: Partial<Record<keyof Nutrients, number | null>>): Nutrients => ({
  ...N,
  ...over,
});
const table = (...ns: Nutrients[]): FoodTable => ({
  foods: ns.map((nutrients) => ({ nutrients })),
});

describe('validateFoodTable', () => {
  it('P1: valid tables validate clean', () => {
    fc.assert(
      fc.property(validFoodTableArb, (t) => {
        const r = validateFoodTable(t);
        expect(r.errors).toEqual([]);
        expect(r.ok).toBe(true);
      }),
      runs,
    );
  });

  const faults: [string, Partial<Record<keyof Nutrients, number | null>>, string, string][] = [
    ['NaN', { proteinG: NaN }, 'notFinite', 'proteinG'],
    ['Infinity', { carbsG: Infinity }, 'notFinite', 'carbsG'],
    ['-Infinity', { fatG: -Infinity }, 'notFinite', 'fatG'],
    ['negative', { fibreG: -1 }, 'outOfBounds', 'fibreG'],
    ['grams above 100', { waterG: 100.5 }, 'outOfBounds', 'waterG'],
    ['kcal above 900', { energyKcal: 901 }, 'outOfBounds', 'energyKcal'],
    ['sodium above bound', { sodiumMg: 40001 }, 'outOfBounds', 'sodiumMg'],
    ['required null', { proteinG: null }, 'missingRequired', 'proteinG'],
    ['energy null', { energyKcal: null }, 'missingRequired', 'energyKcal'],
    ['sugars over carbs', { carbsG: 10, sugarsG: 10.6 }, 'partExceedsWhole', 'sugarsG'],
    ['saturated over fat', { fatG: 8, saturatedFatG: 8.6 }, 'partExceedsWhole', 'saturatedFatG'],
  ];
  it.each(faults)('P2: %s', (_n, over, code, key) => {
    fc.assert(
      fc.property(validFoodTableArb, fc.nat(), (t, k) => {
        const i = k % t.foods.length;
        const doc = copy(t) as unknown as Doc;
        const bad = { ...(at(doc, `foods[${String(i)}].nutrients`) as object), ...over };
        const r = validateFoodTable(
          set(doc, `foods[${String(i)}].nutrients`, bad) as unknown as FoodTable,
        );
        expect(r.ok).toBe(false);
        expect(
          r.errors
            .filter((e) => e.path === `foods[${String(i)}].nutrients.${key}`)
            .map((e) => e.code),
        ).toContain(code);
        // faults on other foods are not reported
        expect(r.errors.every((e) => e.path.startsWith(`foods[${String(i)}].`))).toBe(true);
      }),
      { ...runs, numRuns: 50 },
    );
  });

  it('reports the path of a bad nutrient in a table', () => {
    const r = validateFoodTable(table(N, N, N, nut({ proteinG: NaN })));
    expect(r.errors).toEqual([{ code: 'notFinite', path: 'foods[3].nutrients.proteinG' }]);
  });

  it('treats undefined like null and a non-number as notFinite', () => {
    const r = validateNutrients(
      { ...N, proteinG: undefined, carbsG: 'x' } as unknown as Nutrients,
      'n',
    );
    expect(r.errors.map((e) => [e.code, e.path])).toEqual([
      ['missingRequired', 'n.proteinG'],
      ['notFinite', 'n.carbsG'],
    ]);
  });

  it('optional nulls are fine and never counted as 0', () => {
    const r = validateNutrients(
      nut({ sugarsG: null, saturatedFatG: null, saltG: null, sodiumMg: null, waterG: null }),
      'n',
    );
    expect(r.errors).toEqual([]);
    expect(r.warnings.map((w) => w.code)).not.toContain('saltSodiumMismatch');
  });

  it('massOver100', () => {
    const r = validateNutrients(
      nut({
        proteinG: 30,
        carbsG: 30,
        fatG: 30,
        fibreG: 5,
        waterG: 11,
        sugarsG: null,
        saturatedFatG: null,
      }),
      'n',
    );
    expect(r.errors).toEqual([{ code: 'massOver100', path: 'n' }]);
    const ok = validateNutrients(
      nut({
        proteinG: 30,
        carbsG: 30,
        fatG: 30,
        fibreG: 5,
        waterG: 10,
        sugarsG: null,
        saturatedFatG: null,
      }),
      'n',
    );
    expect(ok.errors).toEqual([]);
  });

  it('part may exceed whole by 0.5 g', () => {
    expect(validateNutrients(nut({ sugarsG: 20.5 }), 'n').errors).toEqual([]);
  });

  it('Atwater warning at the 15% boundary, never blocking', () => {
    const base = { proteinG: 10, carbsG: 20, fatG: 10, fibreG: 5, alcoholG: null }; // 40+80+90+10 = 220
    const at = (e: number) =>
      validateNutrients(nut({ ...base, energyKcal: e, sugarsG: null, saturatedFatG: null }), 'n');
    expect(at(253).warnings.map((w) => w.code)).not.toContain('energyMismatch');
    const r = at(253.1);
    expect(r.warnings).toEqual([{ code: 'energyMismatch', path: 'n.energyKcal' }]);
    expect(r.ok).toBe(true);
    // low-energy foods use the 15 kcal floor
    const low = nut({
      energyKcal: 30,
      proteinG: 1,
      carbsG: 3,
      fatG: 0,
      fibreG: 0,
      sugarsG: null,
      saturatedFatG: null,
    });
    expect(validateNutrients(low, 'n').warnings.map((w) => w.code)).not.toContain('energyMismatch');
    expect(
      validateNutrients({ ...low, energyKcal: 36 }, 'n').warnings.map((w) => w.code),
    ).toContain('energyMismatch');
  });

  it('includes alcohol in the Atwater energy (per 100 ml drink)', () => {
    const wine = nut({
      energyKcal: 85,
      proteinG: 0.1,
      carbsG: 0.2,
      fatG: 0,
      fibreG: 0,
      alcoholG: 11,
      waterG: 87,
      sugarsG: null,
      saturatedFatG: null,
      saltG: null,
      sodiumMg: null,
    });
    expect(validateNutrients(wine, 'n').warnings).toEqual([]);
  });

  it('salt/sodium warning at the boundary', () => {
    const s = (salt: number, sodium: number) =>
      validateNutrients(nut({ saltG: salt, sodiumMg: sodium }), 'n').warnings.map((w) => w.code);
    expect(s(1.09, 400)).toEqual([]); // expected 1.0, tolerance 0.1
    expect(s(1.12, 400)).toContain('saltSodiumMismatch');
    expect(s(0.04, 0)).toEqual([]); // floor 0.05 g
    expect(s(0.07, 0)).toContain('saltSodiumMismatch');
  });
});

const E = (i: number, over: Record<string, unknown> = {}): CatalogEntry =>
  Object.assign(
    {
      id: `f-${String(i)}`,
      name: `Nome ${String(i)}`,
      aliases: [],
      category: 'other',
      basis: 'g',
      refs: {},
    },
    over,
  ) as CatalogEntry;

describe('validateCatalog', () => {
  const faults: [string, unknown[], string, string][] = [
    ['bad slug', [E(1, { id: 'Bad Id' })], 'badSlug', 'entries[0].id'],
    ['long slug', [E(1, { id: 'a'.repeat(41) })], 'badSlug', 'entries[0].id'],
    ['duplicate id', [E(1), E(2, { id: 'f-1' })], 'duplicateId', 'entries[1].id'],
    ['blank name', [E(1, { name: '  ' })], 'blank', 'entries[0].name'],
    ['blank alias', [E(1, { aliases: [''] })], 'blank', 'entries[0].aliases[0]'],
    ['long name', [E(1, { name: 'x'.repeat(81) })], 'tooLong', 'entries[0].name'],
    ['long alias', [E(1, { aliases: ['x'.repeat(81)] })], 'tooLong', 'entries[0].aliases[0]'],
    [
      'alias clash',
      [E(1, { name: 'Grão-de-bico' }), E(2, { name: 'grao de bico' })],
      'aliasClash',
      'entries[1].name',
    ],
    [
      'alias vs name clash',
      [E(1), E(2, { aliases: ['NOME 1'] })],
      'aliasClash',
      'entries[1].aliases[0]',
    ],
    ['unknown category', [E(1, { category: 'sweets' })], 'unknownCategory', 'entries[0].category'],
    ['density low', [E(1, { densityGPerMl: 0.29 })], 'outOfBounds', 'entries[0].densityGPerMl'],
    ['density high', [E(1, { densityGPerMl: 2.01 })], 'outOfBounds', 'entries[0].densityGPerMl'],
    ['density NaN', [E(1, { densityGPerMl: NaN })], 'outOfBounds', 'entries[0].densityGPerMl'],
    ['ml without density', [E(1, { basis: 'ml' })], 'missingDensity', 'entries[0].densityGPerMl'],
    ['nutrients key', [E(1, { nutrients: {} })], 'unknownKey', 'entries[0].nutrients'],
    ['unknown basis', [E(1, { basis: 'kg' })], 'badType', 'entries[0].basis'],
    ['unknown ref source', [E(1, { refs: { foo: 'x' } })], 'unknownKey', 'entries[0].refs.foo'],
    ['blank ref code', [E(1, { refs: { 'insa-tca': '' } })], 'blank', 'entries[0].refs.insa-tca'],
    ['non-string ref', [E(1, { refs: { ciqual: 5 } })], 'badType', 'entries[0].refs.ciqual'],
    ['refs missing', [E(1, { refs: undefined })], 'badType', 'entries[0].refs'],
    ['refNotes not an object', [E(1, { refNotes: 3 })], 'badType', 'entries[0].refNotes'],
    [
      'refNotes source without ref',
      [E(1, { refNotes: { ciqual: { match: 'approx', note: 'x' } } })],
      'unknownKey',
      'entries[0].refNotes.ciqual',
    ],
    [
      'refNotes bad match',
      [E(1, { refs: { ciqual: '1' }, refNotes: { ciqual: { match: 'close', note: 'x' } } })],
      'badType',
      'entries[0].refNotes.ciqual.match',
    ],
    [
      'refNotes blank note',
      [E(1, { refs: { ciqual: '1' }, refNotes: { ciqual: { match: 'approx', note: ' ' } } })],
      'blank',
      'entries[0].refNotes.ciqual.note',
    ],
    [
      'refNotes long note',
      [
        E(1, {
          refs: { ciqual: '1' },
          refNotes: { ciqual: { match: 'approx', note: 'a'.repeat(121) } },
        }),
      ],
      'tooLong',
      'entries[0].refNotes.ciqual.note',
    ],
    [
      'refNotes extra key',
      [
        E(1, {
          refs: { ciqual: '1' },
          refNotes: { ciqual: { match: 'approx', note: 'x', url: 'y' } },
        }),
      ],
      'unknownKey',
      'entries[0].refNotes.ciqual.url',
    ],
    ['aliases missing', [E(1, { aliases: undefined })], 'badType', 'entries[0].aliases'],
    ['alias not a string', [E(1, { aliases: [3] })], 'badType', 'entries[0].aliases[0]'],
    ['name not a string', [E(1, { name: 7 })], 'badType', 'entries[0].name'],
    ['id not a string', [E(1, { id: null })], 'badType', 'entries[0].id'],
    ['entry not an object', [null], 'badType', 'entries[0]'],
  ];
  it.each(faults)('%s', (_n, entries, code, path) => {
    const r = validateCatalog(entries);
    expect(r.ok).toBe(false);
    expect(r.errors).toEqual([{ code, path }]);
  });

  it('accepts a clean catalog, including ml with density and a same-entry repeat', () => {
    const r = validateCatalog([
      E(1, { basis: 'ml', densityGPerMl: 1.03, aliases: ['Nome 1'] }),
      E(2),
    ]);
    expect(r).toEqual({ ok: true, errors: [], warnings: [] });
  });

  it('accepts a bounded refNote on a present ref', () => {
    const r = validateCatalog([
      E(1, {
        refs: { ciqual: '1' },
        refNotes: { ciqual: { match: 'approx', note: 'Proxy: outro feijão cozido' } },
      }),
    ]);
    expect(r.ok).toBe(true);
  });
});
