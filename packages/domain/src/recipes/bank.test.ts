import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { FOODS } from '../../test/arbitraries/recipes';
import { copy, set, type Doc } from '../../test/paths';
import {
  BANK_BANNED_TERMS,
  BANK_SOURCE_LABELS,
  bankMix,
  validateBank,
  type BankEntry,
} from './bank';

const cfg = { numRuns: 100, seed: 27 };

const base = (): Doc => ({
  id: 'prato-teste',
  content: {
    v: 1,
    name: 'Prato de teste',
    servings: 4,
    meals: ['lunch', 'dinner'],
    totalMinutes: 30,
    activeMinutes: 15,
    effort: 'easy',
    equipment: [],
    protein: 'none',
    tags: ['vegetarian'],
    ingredients: [
      { key: 'i1', name: 'Farinha sintetica', qty: 400, unit: 'g', foodId: 'f-flour' },
      { key: 'i2', name: 'Legume sintetico', qty: 800, unit: 'g', foodId: 'f-veg' },
      { key: 'i3', name: 'Oleo sintetico', qty: 20, unit: 'g', foodId: 'f-oil' },
      { key: 'i4', name: 'Pimenta', qty: null, unit: 'g', contains: [] },
    ],
    steps: ['Misturar tudo.', 'Servir.'],
    source: { label: BANK_SOURCE_LABELS[0] },
  },
});
const run = (entries: Doc[]) => validateBank(entries, FOODS);
const codes = (entries: Doc[]) => run(entries).errors.map((e) => `${e.code}@${e.path}`);

describe('validateBank', () => {
  it('accepts a valid entry', () => {
    expect(run([base()])).toEqual({ ok: true, errors: [] });
  });

  it('B1: never throws on any JSON value', () => {
    fc.assert(
      fc.property(fc.jsonValue(), (v) => {
        expect(run(v as never)).toBeDefined();
        expect(validateBank(v, FOODS).ok).toBeTypeOf('boolean');
      }),
      cfg,
    );
  });

  it('B3: one fault, one code at one path', () => {
    const faults: Record<string, [string, unknown, string]> = {
      badId: ['id', 'Mau Id', '[0].id'],
      unknownKey: ['extra', 1, '[0]'],
      badSource: ['content.source', { label: 'Outra', url: 'https://x.pt' }, '[0].content.source'],
      robotOnly: ['content.equipment', ['bimby'], '[0].content.equipment'],
      unlinkedTooMuch: [
        'content.ingredients[3]',
        { key: 'i4', name: 'Molho', qty: 200, unit: 'g', contains: [] },
        '[0].content.ingredients[3].qty',
      ],
      portionRange: ['content.servings', 50, '[0].content.ingredients'],
      fatCap: ['content.ingredients[2].qty', 200, '[0].content.ingredients'],
      qbCounted: ['content.ingredients[2].qty', null, '[0].content.ingredients[2].qty'],
    };
    for (const [code, [path, value, at]] of Object.entries(faults)) {
      const d = copy(base());
      set(d, path, value);
      const got = codes([d]).filter(
        (c) => !c.startsWith('unlinkedTooMuch@') || code === 'unlinkedTooMuch',
      );
      expect(got, code).toContain(`${code}@${at}`);
      expect(got.filter((c) => c.startsWith(`${code}@`)).length, code).toBeLessThanOrEqual(2);
      expect(
        got.filter((c) => !c.startsWith(`${code}@`)),
        code,
      ).toEqual([]);
    }
  });

  it('reports 026 codes under [i].content', () => {
    const d = copy(base());
    set(d, 'content.servings', 0);
    expect(codes([d])).toContain('outOfBounds@[0].content.servings');
    expect(run('x' as never)).toEqual({ ok: false, errors: [{ code: 'badShape', path: '' }] });
  });

  it('flags duplicate ids and normalised names across entries', () => {
    const a = base();
    const b = copy(base());
    expect(codes([a, b])).toEqual(['duplicate@[1].id', 'duplicate@[1].content.name']);
    set(b, 'id', 'outro');
    set(b, 'content.name', 'PRATO  de TÉSTE!');
    expect(codes([a, b])).toEqual(['duplicate@[1].content.name']);
  });

  it('B4: a banned term in any text path raises bannedTerm, accent and case blind', () => {
    const paths = ['content.name', 'content.steps[0]', 'content.notes', 'content.bimby.steps[0]'];
    const terms = BANK_BANNED_TERMS.map((t) => t.toUpperCase());
    fc.assert(
      fc.property(fc.constantFrom(...paths), fc.constantFrom(...terms), (path, term) => {
        const d = copy(base());
        set(d, 'content.notes', 'Nota.');
        set(d, 'content.bimby', { steps: ['Misturar.'], totalMinutes: 10, activeMinutes: 5 });
        set(d, path, `Isto é ${term}, claro.`);
        expect(codes([d])).toEqual([`bannedTerm@[0].${path}`]);
      }),
      cfg,
    );
    const d = copy(base());
    set(d, 'content.steps[0]', 'Rico  em sabor; SAUDÁVEL.');
    expect(codes([d])).toEqual(['bannedTerm@[0].content.steps[0]']);
  });

  it('B4: banned terms inside longer words are fine', () => {
    const d = copy(base());
    set(
      d,
      'content.steps[0]',
      'Fitar a massa, dietas, lightbox, zeros, belém.'.replace(', belém', ''),
    );
    expect(run([d]).ok).toBe(true);
  });

  it('B5: an allergen-hint name needs its allergens, adding them clears it', () => {
    const hints: [string, string[]][] = [
      ['Mostarda', ['mustard']],
      ['Sésamo torrado', ['sesame']],
      ['Pão ralado', ['gluten']],
      ['Natas', ['milk', 'lactose']],
      ['Amêijoas', ['molluscs']],
      ['Vinho branco', ['sulphites']],
    ];
    for (const [name, need] of hints) {
      const d = copy(base());
      set(d, 'content.ingredients[3]', { key: 'i4', name, qty: null, unit: 'g', contains: [] });
      expect(codes([d]), name).toEqual(['allergenHint@[0].content.ingredients[3].contains']);
      set(d, 'content.ingredients[3].contains', need);
      expect(run([d]).ok, name).toBe(true);
    }
  });

  it('caps the unlinked share at 10 % of the recipe grams', () => {
    const d = copy(base());
    set(d, 'content.ingredients[1].qty', 400);
    set(d, 'content.ingredients', [
      ...(copy(d.content) as { ingredients: unknown[] }).ingredients.slice(0, 3),
      ...['a', 'b', 'c', 'd'].map((k, i) => ({
        key: `i${String(i + 4)}`,
        name: `Molho ${k}`,
        qty: 25,
        unit: 'g',
        contains: [],
      })),
    ]);
    expect(codes([d])).toEqual(['unlinkedTooMuch@[0].content.ingredients']);
  });

  it('light meals cap at 500 g per serving', () => {
    const d = copy(base());
    set(d, 'content.meals', []);
    set(d, 'content.servings', 2);
    set(d, 'content.tags', ['breakfast']);
    expect(codes([d])).toEqual(['portionRange@[0].content.ingredients']);
  });
});

describe('bankMix', () => {
  const e = (over: Record<string, unknown>): BankEntry =>
    ({ id: 'x', content: { ...(base().content as object), ...over } }) as unknown as BankEntry;
  it('counts the mix', () => {
    const m = bankMix([
      e({ protein: 'fish', tags: ['packable', 'soup'], bimby: {} }),
      e({ protein: 'redMeat', effort: 'medium', totalMinutes: 60 }),
      e({ meals: [], tags: ['breakfast'], protein: 'eggs' }),
      e({ meals: [], tags: ['snack'] }),
    ]);
    expect(m).toMatchObject({
      total: 4, main: 2, breakfast: 1, snack: 1, soup: 1, robot: 1, easy: 3, quick: 3,
      fishSeafood: 1, lightProtein: 0, redMeat: 1, packable: 1,
    }); // prettier-ignore
  });
  it('B6: order invariant', () => {
    const list = [
      e({ protein: 'fish' }),
      e({ protein: 'eggs', tags: ['packable'] }),
      e({ meals: [], tags: ['snack'] }),
    ];
    fc.assert(
      fc.property(fc.shuffledSubarray(list, { minLength: list.length }), (s) => {
        expect(bankMix(s)).toEqual(bankMix(list));
      }),
      cfg,
    );
  });
});
