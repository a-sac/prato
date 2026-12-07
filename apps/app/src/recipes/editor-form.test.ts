import { RECIPE_BOUNDS, SENSITIVITIES, validateRecipe } from '@prato/domain';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { emptyRecipeForm, nextIngredientKey, parseNumber, toRecipeContent } from './editor-form.ts';
import type { IngredientRow, RecipeForm } from './editor-form.ts';

const SEED = { seed: 26_03, numRuns: 150 };

const fmt = new Intl.NumberFormat('pt-PT', { useGrouping: false, maximumFractionDigits: 2 });

describe('parseNumber', () => {
  it('round-trips pt-PT output and accepts a dot too', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 500_000 }), (cents) => {
        const n = cents / 100;
        const text = fmt.format(n);
        expect(parseNumber(text)).toBe(n);
        expect(parseNumber(text.replace(',', '.'))).toBe(n);
      }),
      SEED,
    );
  });

  it('rejects thousands-style, empty and non-numeric input without NaN', () => {
    fc.assert(
      fc.property(fc.stringMatching(/^[1-9]\d{0,2}$/), fc.stringMatching(/^\d{3}$/), (a, b) => {
        expect(parseNumber(`${a}.${b}`)).toBeNull();
      }),
      SEED,
    );
    for (const bad of ['', '  ', 'abc', 'NaN', '1e5', '-3', '1,2,3', '1.2.3', ',5', '5,', '12 g']) {
      expect(parseNumber(bad)).toBeNull();
    }
    fc.assert(
      fc.property(fc.string(), (s) => {
        const n = parseNumber(s);
        expect(n === null || Number.isFinite(n)).toBe(true);
      }),
      SEED,
    );
    expect(parseNumber('1'.repeat(400))).toBeNull();
  });
});

describe('nextIngredientKey', () => {
  it('is never in used and matches the slug bound', () => {
    fc.assert(
      fc.property(fc.array(fc.stringMatching(/^i[0-9]{1,2}$/), { maxLength: 30 }), (used) => {
        const k = nextIngredientKey(used);
        expect(used).not.toContain(k);
        expect(RECIPE_BOUNDS.slug.test(k)).toBe(true);
      }),
      SEED,
    );
    expect(nextIngredientKey([])).toBe('i1');
    expect(nextIngredientKey(['i1', 'i3'])).toBe('i2');
  });
});

const row = (over: Partial<IngredientRow> = {}): IngredientRow => ({
  key: 'i1',
  name: 'Ingrediente sintético',
  qty: '100',
  unit: 'g',
  choice: 'none',
  contains: [],
  ...over,
});

const complete = (over: Partial<RecipeForm> = {}): RecipeForm => ({
  ...emptyRecipeForm(),
  name: 'Receita sintética',
  servings: '2',
  totalMinutes: '40',
  activeMinutes: '15',
  effort: 'easy',
  protein: 'none',
  ingredients: [row()],
  steps: [{ id: 's1', text: 'Fazer.' }],
  ...over,
});

describe('toRecipeContent', () => {
  it('builds the exact document with no foodId', () => {
    const { content, issues } = toRecipeContent(complete());
    expect(issues).toEqual([]);
    expect(content).toEqual({
      v: 1,
      name: 'Receita sintética',
      servings: 2,
      meals: ['lunch', 'dinner'],
      totalMinutes: 40,
      activeMinutes: 15,
      effort: 'easy',
      equipment: [],
      protein: 'none',
      tags: [],
      ingredients: [
        { key: 'i1', name: 'Ingrediente sintético', qty: 100, unit: 'g', contains: [] },
      ],
      steps: ['Fazer.'],
    });
  });

  it('q.b. sends qty null; comma decimals work; CRLF and padding are normalised', () => {
    const { content } = toRecipeContent(
      complete({
        name: '  Sopa  ',
        ingredients: [row({ unit: 'qb', qty: '' }), row({ key: 'i2', unit: 'unit', qty: '1,5' })],
        steps: [{ id: 's1', text: ' a\r\nb ' }],
      }),
    );
    const ings = content.ingredients as { qty: number | null }[];
    expect(ings.map((i) => i.qty)).toEqual([null, 1.5]);
    expect(content.name).toBe('Sopa');
    expect(content.steps).toEqual(['a\nb']);
  });

  it('reports unreadable numbers as notFinite and never emits NaN or null', () => {
    const r = toRecipeContent(complete({ servings: '1.000', ingredients: [row({ qty: 'duas' })] }));
    expect(r.issues).toEqual([
      { code: 'notFinite', path: 'ingredients[0].qty' },
      { code: 'notFinite', path: 'servings' },
    ]);
    expect(JSON.stringify(r.content)).not.toContain('null');
  });

  it('maps allergen choices: none, some in SENSITIVITIES order, some without chips, unset', () => {
    const r = toRecipeContent(
      complete({
        ingredients: [
          row({ choice: 'some', contains: ['soy', 'gluten'] }),
          row({ key: 'i2', choice: 'some', contains: [] }),
          row({ key: 'i3', choice: 'unset' }),
        ],
      }),
    );
    const ings = r.content.ingredients as Record<string, unknown>[];
    expect(ings[0]?.contains).toEqual(['gluten', 'soy']);
    expect('contains' in (ings[1] ?? {})).toBe(false);
    expect('contains' in (ings[2] ?? {})).toBe(false);
    expect(r.issues).toEqual([{ code: 'blank', path: 'ingredients[1].contains' }]);
  });

  it('drops blank rows and steps, keeping the index maps', () => {
    const r = toRecipeContent(
      complete({
        ingredients: [row({ key: 'i1', name: '', qty: '', choice: 'unset' }), row({ key: 'i2' })],
        steps: [
          { id: 's1', text: '  ' },
          { id: 's2', text: 'Passo' },
        ],
      }),
    );
    expect(r.ingredientRow).toEqual(['i2']);
    expect(r.stepRow).toEqual(['s2']);
  });

  it('leaves unchosen effort, protein and blank numbers out (never guessed)', () => {
    const { content } = toRecipeContent(emptyRecipeForm());
    for (const k of ['servings', 'totalMinutes', 'activeMinutes', 'effort', 'protein']) {
      expect(k in content).toBe(false);
    }
    expect(content.meals).toEqual(['lunch', 'dinner']);
    expect(content.ingredients).toEqual([]);
    expect(content.steps).toEqual([]);
  });

  const arbRow = fc.record({
    name: fc.constantFrom('', ' ', 'Cenoura', 'Arroz'),
    qty: fc.constantFrom('', '10', '2,5'),
    unit: fc.constantFrom('g', 'ml', 'unit', 'qb'),
    choice: fc.constantFrom('unset', 'none', 'some'),
    contains: fc.subarray([...SENSITIVITIES]),
  });

  it('properties: keeps order, unique slug keys, valid contains order, no foodId', () => {
    fc.assert(
      fc.property(
        fc.array(arbRow, { minLength: 1, maxLength: 8 }),
        fc.array(fc.constantFrom('', '  ', 'Passo'), { maxLength: 6 }),
        (rows, steps) => {
          const form = complete({
            ingredients: rows.map((r, i) => ({ ...r, key: `i${String(i + 1)}` })),
            steps: steps.map((text, i) => ({ id: `s${String(i + 1)}`, text })),
          });
          const r = toRecipeContent(form);
          const ings = r.content.ingredients as { key: string; contains?: string[] }[];
          const kept = form.ingredients.filter(
            (x) => x.name.trim() !== '' || x.qty.trim() !== '' || x.choice !== 'unset',
          );
          expect(ings.map((i) => i.key)).toEqual(kept.map((x) => x.key));
          expect(r.ingredientRow).toEqual(ings.map((i) => i.key));
          expect(new Set(r.ingredientRow).size).toBe(r.ingredientRow.length);
          for (const i of ings) {
            expect(RECIPE_BOUNDS.slug.test(i.key)).toBe(true);
            expect('foodId' in i).toBe(false);
            if (i.contains) {
              expect(i.contains).toEqual(SENSITIVITIES.filter((s) => i.contains?.includes(s)));
            }
          }
          expect(r.content.steps).toEqual(
            form.steps.filter((s) => s.text.trim() !== '').map((s) => s.text),
          );
          expect(JSON.stringify(r.content)).not.toContain('NaN');
        },
      ),
      SEED,
    );
  });

  it('a complete form validates with at most missingContains on rows without a choice', () => {
    fc.assert(
      fc.property(fc.array(arbRow, { minLength: 1, maxLength: 5 }), (rows) => {
        const full = rows.map((r, i) => ({
          ...r,
          name: r.name.trim() === '' ? 'Nome' : r.name,
          qty: r.qty === '' ? '3' : r.qty,
          key: `i${String(i + 1)}`,
        }));
        const form = complete({ ingredients: full });
        const r = toRecipeContent(form);
        const errors = validateRecipe(r.content, new Map()).errors.filter(
          (e) => e.code !== 'missingContains',
        );
        const blanks = r.issues.map((i) => i.path);
        // only unreadable-free input: chips-less "some" rows are a client issue, not a validator one
        expect(errors).toEqual([]);
        expect(blanks.every((p) => p.endsWith('.contains'))).toBe(true);
      }),
      SEED,
    );
  });
});
