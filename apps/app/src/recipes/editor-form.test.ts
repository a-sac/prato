import {
  EQUIPMENT,
  RECIPE_BOUNDS,
  RECIPE_TAGS,
  SENSITIVITIES,
  validateRecipe,
} from '@prato/domain';
import type { RecipeContent } from '@prato/domain';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  editIngredientName,
  emptyIngredientRow,
  emptyRecipeForm,
  formatEditNumber,
  fromRecipeContent,
  moveStep,
  nextIngredientKey,
  nextStepId,
  parseNumber,
  toRecipeContent,
} from './editor-form.ts';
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
  gramsEach: '',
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

  it('rows the catalog answers for send no contains and no blank-allergen issue (026h)', () => {
    const form = complete();
    const [row] = form.ingredients;
    if (!row) throw new Error('no row');
    row.choice = 'some';
    row.contains = [];
    expect(toRecipeContent(form).issues).toEqual([
      { code: 'blank', path: 'ingredients[0].contains' },
    ]);
    const { content, issues } = toRecipeContent(form, () => true);
    expect(issues).toEqual([]);
    expect(content.ingredients).toEqual([
      { key: 'i1', name: 'Ingrediente sintético', qty: 100, unit: 'g' },
    ]);
  });

  it('a catalog row sends exactly its declared extras, never fewer; others are unchanged (026h, ADR-083)', () => {
    const choice = fc.constantFrom<IngredientRow['choice']>('unset', 'none', 'some');
    fc.assert(
      fc.property(choice, fc.subarray([...SENSITIVITIES]), (c, contains) => {
        const form = complete({ ingredients: [row({ choice: c, contains, name: 'Massa crua' })] });
        const linked = toRecipeContent(form, () => true).content.ingredients as Record<
          string,
          unknown
        >[];
        const chosen = SENSITIVITIES.filter((x) => contains.includes(x));
        if (c === 'some' && chosen.length > 0) expect(linked[0]?.contains).toEqual(chosen);
        else expect('contains' in (linked[0] ?? {})).toBe(false);
        const plain = toRecipeContent(form).content.ingredients as Record<string, unknown>[];
        if (c === 'none') expect(plain[0]?.contains).toEqual([]);
        else if (c === 'some' && chosen.length > 0) expect(plain[0]?.contains).toEqual(chosen);
        else expect('contains' in (plain[0] ?? {})).toBe(false);
      }),
      SEED,
    );
  });

  it('a name edit also drops the server-asked allergen choice (026h)', () => {
    const row = { ...emptyIngredientRow([]), ask: true, foodId: 'x' };
    expect(editIngredientName(row, 'Outro').ask).toBeUndefined();
  });

  it('a stored unlinked row with its own allergens keeps asking, so the catalog cannot hide them (026h)', () => {
    const base = toRecipeContent(complete()).content as unknown as RecipeContent;
    const stored = {
      ...base,
      ingredients: [{ key: 'i1', name: 'Massa crua', qty: 1, unit: 'unit', contains: ['eggs'] }],
    } as unknown as RecipeContent;
    const form = fromRecipeContent(stored);
    expect(form.ingredients[0]?.ask).toBe(true);
    const { content } = toRecipeContent(form, () => false);
    expect((content.ingredients as { contains?: string[] }[])[0]?.contains).toEqual(['eggs']);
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
    gramsEach: fc.constantFrom('', '60'),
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

describe('026e: editing', () => {
  const word = fc.stringMatching(/^[A-Za-z]{1,12}$/);
  const sens = fc.subarray([...SENSITIVITIES]);
  const rowArb = (i: number): fc.Arbitrary<RecipeContent['ingredients'][number]> =>
    fc
      .record({
        name: word,
        kind: fc.constantFrom('g', 'ml', 'unit', 'qb'),
        n: fc.integer({ min: 1, max: 4000 }),
        contains: fc.option(sens, { nil: undefined }),
        foodId: fc.option(word, { nil: undefined }),
        gramsEach: fc.option(fc.integer({ min: 1, max: 2000 }), { nil: undefined }),
      })
      .map((r) => ({
        key: `i${String(i + 1)}`,
        name: r.name,
        qty: r.kind === 'qb' ? null : r.kind === 'unit' ? r.n / 4 : r.n / 2,
        unit: r.kind === 'qb' ? 'g' : r.kind,
        ...(r.contains === undefined ? {} : { contains: r.contains }),
        ...(r.foodId === undefined ? {} : { foodId: r.foodId }),
        ...(r.gramsEach === undefined || r.kind !== 'unit' ? {} : { gramsEach: r.gramsEach }),
      }));

  const recipeArb: fc.Arbitrary<RecipeContent> = fc
    .record({
      name: word,
      servings: fc.integer({ min: 1, max: 20 }),
      meals: fc.constantFrom(['lunch'], ['dinner'], ['lunch', 'dinner']),
      total: fc.integer({ min: 1, max: 600 }),
      effort: fc.constantFrom('easy', 'medium', 'involved'),
      protein: fc.constantFrom('fish', 'none', 'legumes'),
      equipment: fc.subarray([...EQUIPMENT]),
      tags: fc.subarray(RECIPE_TAGS.filter((x) => x !== 'breakfast' && x !== 'snack')),
      rows: fc
        .integer({ min: 1, max: 5 })
        .chain((n) => fc.tuple(...Array.from({ length: n }, (_, i) => rowArb(i)))),
      steps: fc.array(word, { minLength: 1, maxLength: 4 }),
      notes: fc.option(word, { nil: undefined }),
      source: fc.option(
        fc
          .record({
            label: word,
            url: fc.option(
              word.map((w) => `https://example.org/${w}`),
              { nil: undefined },
            ),
          })
          .map(({ label, url }) => ({ label, ...(url === undefined ? {} : { url }) })),
        { nil: undefined },
      ),
      bimby: fc.option(
        fc.record({
          steps: fc.array(word, { minLength: 1, maxLength: 2 }),
          totalMinutes: fc.integer({ min: 1, max: 100 }),
          activeMinutes: fc.integer({ min: 1, max: 100 }),
        }),
        { nil: undefined },
      ),
    })
    .map(
      (r) =>
        ({
          v: 1,
          name: r.name,
          servings: r.servings,
          meals: r.meals,
          totalMinutes: r.total,
          activeMinutes: 1,
          effort: r.effort,
          equipment: r.equipment,
          protein: r.protein,
          tags: r.tags,
          ingredients: r.rows,
          steps: r.steps,
          ...(r.bimby ? { bimby: r.bimby } : {}),
          ...(r.notes === undefined ? {} : { notes: r.notes }),
          ...(r.source ? { source: r.source } : {}),
        }) as unknown as RecipeContent,
    );

  const tagRow = fc.record({
    name: fc.constantFrom('Cenoura', 'Arroz'),
    qty: fc.constantFrom('10', '2,5'),
    unit: fc.constantFrom('g', 'ml'),
    choice: fc.constantFrom('unset', 'none', 'some'),
    contains: fc.subarray([...SENSITIVITIES]),
  });

  it('ingredient contains never depends on the tags', () => {
    fc.assert(
      fc.property(
        fc.subarray([...RECIPE_TAGS]),
        fc.array(tagRow, { minLength: 1, maxLength: 4 }),
        (tags, rows) => {
          const base = {
            ...emptyRecipeForm(),
            name: 'Receita sintética',
            ingredients: rows.map((r, i) => ({
              ...emptyIngredientRow([]),
              key: `i${String(i + 1)}`,
              ...r,
            })),
          };
          const withTags = toRecipeContent({ ...base, tags }).content.ingredients;
          const without = toRecipeContent({ ...base, tags: [] }).content.ingredients;
          expect(withTags).toEqual(without);
        },
      ),
      SEED,
    );
  });

  it('toRecipeContent(fromRecipeContent(c)) is c (026f AC10, 026g)', () => {
    fc.assert(
      fc.property(recipeArb, (c) => {
        const out = toRecipeContent(fromRecipeContent(c));
        expect(out.issues).toEqual([]);
        expect(out.content).toEqual(c);
        expect(validateRecipe(out.content, new Map()).errors.map((e) => e.code)).not.toContain(
          'badUrl',
        );
      }),
      SEED,
    );
  });

  it('emits equipment and tags in vocabulary order without duplicates, for any checked set', () => {
    fc.assert(
      fc.property(
        fc.shuffledSubarray([...EQUIPMENT]),
        fc.shuffledSubarray([...RECIPE_TAGS]),
        (equipment, tags) => {
          const { content } = toRecipeContent(complete({ equipment, tags: [...tags, ...tags] }));
          expect(content.equipment).toEqual(EQUIPMENT.filter((e) => equipment.includes(e)));
          expect(content.tags).toEqual(RECIPE_TAGS.filter((x) => tags.includes(x)));
        },
      ),
      SEED,
    );
  });

  it('a breakfast-only form has no meals, the tag, and validates', () => {
    const { content } = toRecipeContent(
      complete({ lunch: false, dinner: false, tags: ['breakfast'] }),
    );
    expect(content.meals).toEqual([]);
    expect(content.tags).toEqual(['breakfast']);
    expect(validateRecipe(content, new Map()).errors).toEqual([]);
    const none = toRecipeContent(complete({ lunch: false, dinner: false }));
    expect(validateRecipe(none.content, new Map()).errors.map((e) => e.code)).toContain('noMeal');
  });

  it('gramsEach is sent iff the unit is "un." and it is not blank; the value is kept otherwise', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('g', 'ml', 'unit', 'qb'),
        fc.constantFrom('', '  ', '60', '12,5'),
        (unit, gramsEach) => {
          const { content } = toRecipeContent(
            complete({ ingredients: [row({ unit, gramsEach })] }),
          );
          const ing = (content.ingredients as Record<string, unknown>[])[0];
          expect('gramsEach' in (ing ?? {})).toBe(unit === 'unit' && gramsEach.trim() !== '');
        },
      ),
      SEED,
    );
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 2000 }), (n) => {
        expect(parseNumber(formatEditNumber(n))).toBe(n);
      }),
      SEED,
    );
    const bad = toRecipeContent(
      complete({ ingredients: [row({ unit: 'unit', gramsEach: 'abc' })] }),
    );
    expect(bad.issues).toEqual([{ code: 'notFinite', path: 'ingredients[0].gramsEach' }]);
  });

  it('blank notes and source leave the keys out; a url without a label is a blank label', () => {
    const blank = toRecipeContent(
      complete({ notes: '  ', sourceLabel: ' ', sourceUrl: '' }),
    ).content;
    expect('notes' in blank).toBe(false);
    expect('source' in blank).toBe(false);
    const named = toRecipeContent(complete({ sourceLabel: ' Livro ', notes: 'a\r\nb' })).content;
    expect(named.source).toEqual({ label: 'Livro' });
    expect(named.notes).toBe('a\nb');
    const noLabel = toRecipeContent(complete({ sourceUrl: 'https://example.org' })).content;
    expect(validateRecipe(noLabel, new Map()).errors).toContainEqual(
      expect.objectContaining({ code: 'blank', path: 'source.label' }),
    );
    const long = toRecipeContent(
      complete({ sourceLabel: 'L', sourceUrl: `https://${'a'.repeat(300)}` }),
    );
    expect(long.issues).toEqual([{ code: 'tooLong', path: 'source.url', params: { max: 300 } }]);
  });

  it('reports the unit of each emitted row', () => {
    const r = toRecipeContent(
      complete({ ingredients: [row({ unit: 'ml' }), row({ key: 'i2', unit: 'unit', qty: '2' })] }),
    );
    expect(r.ingredientUnit).toEqual(['ml', 'unit']);
  });

  it('moveStep: a permutation that swaps neighbours, undone by the opposite move, no-op at edges', () => {
    const steps = fc.array(fc.stringMatching(/^[a-z]{1,4}$/), { minLength: 1, maxLength: 8 });
    fc.assert(
      fc.property(steps, fc.nat(20), fc.constantFrom(-1, 1), (texts, i, dir) => {
        const list = texts.map((text, n) => ({ id: `s${String(n + 1)}`, text }));
        const idx = i % list.length;
        const out = moveStep(list, idx, dir);
        expect([...out].sort((a, b) => a.id.localeCompare(b.id))).toEqual(
          [...list].sort((a, b) => a.id.localeCompare(b.id)),
        );
        const to = idx + dir;
        if (to < 0 || to >= list.length) expect(out).toEqual(list);
        else {
          expect(out[to]).toEqual(list[idx]);
          expect(out[idx]).toEqual(list[to]);
          expect(moveStep(out, to, dir === 1 ? -1 : 1)).toEqual(list);
        }
      }),
      SEED,
    );
  });

  it('formatEditNumber round-trips through parseNumber', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 400_000 }), (q) => {
        const n = q / 4;
        expect(parseNumber(formatEditNumber(n))).toBe(n);
      }),
      SEED,
    );
    expect(formatEditNumber(1.5)).toBe('1,5');
    expect(formatEditNumber(1250)).toBe('1250');
  });

  it('prefills q.b., choices and step ids', () => {
    const f = fromRecipeContent({
      v: 1, name: 'X', servings: 2, meals: ['dinner'], totalMinutes: 5, activeMinutes: 5,
      effort: 'easy', equipment: [], protein: 'none', tags: [],
      ingredients: [
        { key: 'a', name: 'A', qty: null, unit: 'g' },
        { key: 'b', name: 'B', qty: 1.5, unit: 'unit', contains: [] },
        { key: 'c', name: 'C', qty: 2, unit: 'g', contains: ['soy'] },
      ],
      steps: ['p', 'q'],
    }); // prettier-ignore
    expect(f.lunch).toBe(false);
    expect(f.notes).toBe('');
    expect(f.ingredients.map((r) => r.gramsEach)).toEqual(['', '', '']);
    expect(f.ingredients.map((r) => [r.key, r.qty, r.unit, r.choice])).toEqual([
      ['a', '', 'qb', 'unset'],
      ['b', '1,5', 'unit', 'none'],
      ['c', '2', 'g', 'some'],
    ]);
    expect(f.steps.map((s) => s.id)).toEqual(['s1', 's2']);
  });

  it('editIngredientName drops only that row foodId', () => {
    fc.assert(
      fc.property(word, (text) => {
        const base = emptyIngredientRow([]);
        const linked = { ...base, name: 'x', foodId: 'f' };
        const out = editIngredientName(linked, text);
        expect(out.foodId).toBeUndefined();
        expect(out.name).toBe(text);
        expect('foodId' in out).toBe(false);
      }),
      SEED,
    );
  });

  it('without a base, 026c holds: no equipment, tags or foodId', () => {
    const { content } = toRecipeContent({
      ...emptyRecipeForm(),
      name: 'N',
      servings: '1',
      ingredients: [{ ...emptyIngredientRow([]), name: 'A', qty: '1' }],
    });
    expect(content.equipment).toEqual([]);
    expect(content.tags).toEqual([]);
    expect(JSON.stringify(content)).not.toContain('foodId');
  });

  it('a re-added key is never a loaded one', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 6 }),
        fc.array(fc.integer({ min: 0, max: 5 })),
        (n, removals) => {
          const loaded = Array.from({ length: n }, (_, i) => `i${String(i + 1)}`);
          let current = [...loaded];
          for (const r of removals) current = current.filter((_, i) => i !== r);
          expect(loaded).not.toContain(nextIngredientKey([...loaded, ...current]));
        },
      ),
      SEED,
    );
  });
});

describe('stored allergens survive a rename to a catalog name (026h)', () => {
  it('a stored unlinked row with contains [eggs], renamed to a catalog name, still sends eggs', () => {
    const base = toRecipeContent(complete()).content as unknown as RecipeContent;
    const stored = {
      ...base,
      ingredients: [{ key: 'i1', name: 'Massa crua', qty: 1, unit: 'unit', contains: ['eggs'] }],
    } as unknown as RecipeContent;
    const form = fromRecipeContent(stored);
    const [r] = form.ingredients;
    if (!r) throw new Error('no row');
    form.ingredients[0] = editIngredientName(r, 'Massa crua ');
    const { content } = toRecipeContent(form, () => true);
    expect((content.ingredients as { contains?: string[] }[])[0]?.contains).toEqual(['eggs']);
  });
});

describe('026g: Bimby version', () => {
  const on = (over: Partial<RecipeForm> = {}) =>
    complete({
      bimbyOn: true,
      bimbyTotal: '30',
      bimbyActive: '5',
      bimbySteps: [
        { id: 'b1', text: ' Picar. ' },
        { id: 'b2', text: '' },
        { id: 'b3', text: 'Cozer.' },
      ],
      ...over,
    });

  it('on: blank steps are dropped and the ids follow the document; off omits bimby', () => {
    const r = toRecipeContent(on());
    expect(r.issues).toEqual([]);
    expect(r.content.bimby).toEqual({
      steps: ['Picar.', 'Cozer.'],
      totalMinutes: 30,
      activeMinutes: 5,
    });
    expect(r.bimbyStepRow).toEqual(['b1', 'b3']);
    const off = toRecipeContent(on({ bimbyOn: false }));
    expect('bimby' in off.content).toBe(false);
    expect(off.bimbyStepRow).toEqual([]);
  });

  it('unreadable or blank times: notFinite client-side, or left out for the server', () => {
    expect(toRecipeContent(on({ bimbyTotal: 'x' })).issues).toEqual([
      { code: 'notFinite', path: 'bimby.totalMinutes' },
    ]);
    const blank = toRecipeContent(on({ bimbyActive: '' }));
    expect(blank.issues).toEqual([]);
    expect(blank.content.bimby).not.toHaveProperty('activeMinutes');
  });

  it('a recipe without a Bimby version loads off and empty, and typed values are kept off', () => {
    const form = fromRecipeContent(toRecipeContent(complete()).content as unknown as RecipeContent);
    expect(form).toMatchObject({
      bimbyOn: false,
      bimbyTotal: '',
      bimbyActive: '',
      bimbySteps: [{ id: 'b1', text: '' }],
    });
    expect(nextStepId(['b1', 'b2'], 'b')).toBe('b3');
    expect(nextStepId(['s1', 'b1'])).toBe('s2');
  });
});
