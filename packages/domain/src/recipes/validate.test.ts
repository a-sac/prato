import { describe, expect, it } from 'vitest';
import { copy, del, push, set, type Doc } from '../../test/paths';
import { FOODS } from '../../test/arbitraries/recipes';
import { RECIPE_BOUNDS } from './bounds';
import { RECIPE_ISSUE_CODES, validateRecipe } from './validate';

const base = (): Doc => ({
  v: 1,
  name: 'Receita sintetica r-001',
  servings: 2,
  meals: ['lunch'],
  totalMinutes: 30,
  activeMinutes: 10,
  effort: 'easy',
  equipment: ['oven'],
  protein: 'none',
  tags: ['packable'],
  ingredients: [
    { key: 'a', name: 'Farinha sintetica', qty: 100, unit: 'g', foodId: 'f-flour' },
    { key: 'b', name: 'Molho', qty: 2, unit: 'unit', contains: [] },
  ],
  steps: ['Misturar.'],
});

const run = (edit: (d: Doc) => void) => {
  const d = copy(base());
  edit(d);
  return validateRecipe(d, FOODS);
};
const codes = (edit: (d: Doc) => void) => run(edit).errors.map((e) => `${e.code}@${e.path}`);

describe('validateRecipe', () => {
  it('accepts a valid recipe', () => {
    expect(validateRecipe(base(), FOODS)).toEqual({ ok: true, errors: [], warnings: [] });
  });
  it('is total on junk', () => {
    for (const v of [null, 1, 'x', [], undefined, { v: 2 }])
      expect(validateRecipe(v, FOODS).ok).toBe(false);
  });
  it('exports a code tuple covering qbCounted', () => {
    expect(RECIPE_ISSUE_CODES).toContain('qbCounted');
  });

  const cases: [string, (d: Doc) => void, string][] = [
    ['unknown key', (d) => set(d, 'extra', 1), 'unknownKey@'],
    ['unknown nested key', (d) => set(d, 'ingredients[0].x', 1), 'unknownKey@ingredients[0]'],
    ['version', (d) => set(d, 'v', 2), 'badShape@v'],
    ['servings 0', (d) => set(d, 'servings', 0), 'outOfBounds@servings'],
    ['servings frac', (d) => set(d, 'servings', 1.5), 'outOfBounds@servings'],
    ['servings NaN', (d) => set(d, 'servings', NaN), 'notFinite@servings'],
    ['servings str', (d) => set(d, 'servings', '2'), 'badShape@servings'],
    ['total 601', (d) => set(d, 'totalMinutes', 601), 'outOfBounds@totalMinutes'],
    ['active over', (d) => set(d, 'activeMinutes', 31), 'activeOverTotal@activeMinutes'],
    ['meals empty', (d) => set(d, 'meals', []), 'noMeal@meals'],
    ['meal dup', (d) => set(d, 'meals', ['lunch', 'lunch']), 'duplicate@meals[1]'],
    ['meal unknown', (d) => set(d, 'meals', ['brunch']), 'unknownValue@meals[0]'],
    ['equipment unknown', (d) => set(d, 'equipment', ['wok']), 'unknownValue@equipment[0]'],
    ['protein unknown', (d) => set(d, 'protein', 'beef'), 'unknownValue@protein'],
    ['effort unknown', (d) => set(d, 'effort', 'hard'), 'unknownValue@effort'],
    ['tag unknown', (d) => set(d, 'tags', ['x']), 'unknownValue@tags[0]'],
    ['tag derived', (d) => set(d, 'tags', ['fish']), 'derivedTag@tags[0]'],
    ['tags dup', (d) => set(d, 'tags', ['raw', 'raw']), 'duplicate@tags[1]'],
    ['name blank', (d) => set(d, 'name', ''), 'blank@name'],
    ['name newline', (d) => set(d, 'name', 'a\nb'), 'badText@name'],
    ['name tab', (d) => set(d, 'name', 'a\tb'), 'badText@name'],
    ['name CR', (d) => set(d, 'name', 'a\rb'), 'badText@name'],
    ['name surrogate', (d) => set(d, 'name', 'a\uD800'), 'badText@name'],
    ['name padded', (d) => set(d, 'name', ' a'), 'badShape@name'],
    ['name long', (d) => set(d, 'name', 'a'.repeat(81)), 'tooLong@name'],
    ['step CR', (d) => set(d, 'steps[0]', 'a\r\nb'), 'badText@steps[0]'],
    ['step long', (d) => set(d, 'steps[0]', 'a'.repeat(601)), 'tooLong@steps[0]'],
    ['steps empty', (d) => set(d, 'steps', []), 'outOfBounds@steps'],
    ['steps many', (d) => set(d, 'steps', Array<string>(41).fill('a')), 'tooMany@steps'],
    ['notes long', (d) => set(d, 'notes', 'a'.repeat(1001)), 'tooLong@notes'],
    ['url http', (d) => set(d, 'source', { label: 'L', url: 'http://x.pt' }), 'badUrl@source.url'],
    ['url space', (d) => set(d, 'source', { label: 'L', url: 'https://x y' }), 'badUrl@source.url'],
    ['source key', (d) => set(d, 'source', { label: 'L', z: 1 }), 'unknownKey@source'],
    [
      'bimby times',
      (d) => set(d, 'bimby', { steps: ['a'], totalMinutes: 601, activeMinutes: 0 }),
      'outOfBounds@bimby.totalMinutes',
    ],
    [
      'bimby active',
      (d) => set(d, 'bimby', { steps: ['a'], totalMinutes: 5, activeMinutes: 9 }),
      'activeOverTotal@bimby.activeMinutes',
    ],
    [
      'bimby steps',
      (d) => set(d, 'bimby', { steps: [], totalMinutes: 5, activeMinutes: 1 }),
      'outOfBounds@bimby.steps',
    ],
    ['ingredients empty', (d) => set(d, 'ingredients', []), 'outOfBounds@ingredients'],
    [
      'ingredient key dup',
      (d) => set(d, 'ingredients[1].key', 'a'),
      'duplicate@ingredients[1].key',
    ],
    [
      'ingredient key bad',
      (d) => set(d, 'ingredients[1].key', 'A b'),
      'badShape@ingredients[1].key',
    ],
    ['qty 0', (d) => set(d, 'ingredients[0].qty', 0), 'outOfBounds@ingredients[0].qty'],
    ['qty 5001', (d) => set(d, 'ingredients[0].qty', 5001), 'outOfBounds@ingredients[0].qty'],
    ['qty unit 101', (d) => set(d, 'ingredients[1].qty', 101), 'outOfBounds@ingredients[1].qty'],
    ['qty step', (d) => set(d, 'ingredients[1].qty', 1.1), 'badStep@ingredients[1].qty'],
    ['qty Infinity', (d) => set(d, 'ingredients[0].qty', Infinity), 'notFinite@ingredients[0].qty'],
    ['qty string', (d) => set(d, 'ingredients[0].qty', 'x'), 'badShape@ingredients[0].qty'],
    [
      'unit unknown',
      (d) => set(d, 'ingredients[0].unit', 'cup'),
      'unknownValue@ingredients[0].unit',
    ],
    [
      'gramsEach 0',
      (d) => set(d, 'ingredients[1].gramsEach', 0),
      'outOfBounds@ingredients[1].gramsEach',
    ],
    [
      'grams over',
      (d) =>
        push(d, 'ingredients', {
          key: 'c',
          name: 'x',
          qty: 100,
          unit: 'unit',
          gramsEach: 2000,
          contains: [],
        }),
      'outOfBounds@ingredients[2].qty',
    ],
    [
      'unknown food',
      (d) => set(d, 'ingredients[0].foodId', 'f-nope'),
      'unknownFoodId@ingredients[0].foodId',
    ],
    [
      'ml no density',
      (d) => set(d, 'ingredients[0].unit', 'ml'),
      'notConvertible@ingredients[0].unit',
    ],
    [
      'unit no gramsEach',
      (d) => set(d, 'ingredients[0].unit', 'unit'),
      'notConvertible@ingredients[0].unit',
    ],
    [
      'missing contains',
      (d) => del(d, 'ingredients[1].contains'),
      'missingContains@ingredients[1].contains',
    ],
    [
      'contains unknown',
      (d) => set(d, 'ingredients[1].contains', ['x']),
      'unknownValue@ingredients[1].contains[0]',
    ],
    [
      'contains dup',
      (d) => set(d, 'ingredients[1].contains', ['soy', 'soy']),
      'duplicate@ingredients[1].contains[1]',
    ],
    ['missing field', (d) => del(d, 'effort'), 'badShape@effort'],
  ];
  it.each(cases)('%s', (_n, edit, expected) => {
    expect(codes(edit)).toEqual([expected]);
  });

  it('allows no meals with a breakfast or snack tag', () => {
    expect(
      run((d) => {
        set(d, 'meals', []);
        set(d, 'tags', ['snack']);
      }).ok,
    ).toBe(true);
  });
  it('allows newlines in steps and notes', () => {
    expect(
      run((d) => {
        set(d, 'steps[0]', 'a\nb');
        set(d, 'notes', 'x\ny');
      }).ok,
    ).toBe(true);
  });
  it('allows free-text contains of []', () => {
    expect(run((d) => set(d, 'ingredients[1].contains', [])).ok).toBe(true);
  });
  it('warns qbCounted for q.b. mapped to a non-other category, not for other', () => {
    const r = run((d) => {
      set(d, 'ingredients[0].qty', null);
      push(d, 'ingredients', { key: 'c', name: 'Sal', qty: null, unit: 'g', foodId: 'f-salt' });
    });
    expect(r.ok).toBe(true);
    expect(r.warnings).toEqual([{ code: 'qbCounted', path: 'ingredients[0].qty' }]);
  });
  it('never leaks recipe text into issues', () => {
    const r = run((d) => {
      set(d, 'name', '§\n');
      set(d, 'steps[0]', '§\r');
    });
    expect(JSON.stringify(r)).not.toContain('§');
  });
  it('exposes the bounds', () => {
    expect(RECIPE_BOUNDS.gramsMax).toBe(5000);
  });
});
