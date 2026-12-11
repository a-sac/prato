import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { normaliseName } from '../foods/normalise';
import { utf8Bytes } from '../utf8';
import { RECIPE_PROTEINS, RECIPE_TAGS, type RecipeContent, type RecipeFoods } from './types';
import {
  BRIEF_SEARCH_BYTES,
  FULL_SEARCH_PAGE,
  isSearchTag,
  recipeBrief,
  searchPage,
  searchRecipes,
} from './mcp-search';
import { toRecipeInput } from './input';

const cfg = { numRuns: 200, seed: 353 };
const FOODS: RecipeFoods = new Map([
  ['leite', { category: 'dairy' as never, contains: ['milk', 'lactose'] as never }],
]);

function recipe(name: string, over: Partial<RecipeContent> = {}, ings: string[] = ['Arroz']) {
  const content: RecipeContent = {
    v: 1,
    name,
    servings: 2,
    meals: ['lunch'],
    totalMinutes: 30,
    activeMinutes: 10,
    effort: 'easy',
    equipment: [],
    protein: 'none',
    tags: [],
    ingredients: ings.map((n, k) => ({ key: `i${String(k + 1)}`, name: n, qty: 1, unit: 'unit' })),
    steps: ['Cozinhar.'],
    ...over,
  };
  return { nameKey: normaliseName(name), content };
}

describe('searchRecipes (AC8)', () => {
  const rows = [
    recipe('Sopa de legumes', { tags: ['soup'] }, ['Cenoura']),
    recipe('Arroz de pato', { protein: 'poultry' }, ['Pato', 'Arroz']),
    recipe('Salada', {}, ['Arroz de sushi']),
    recipe('Bacalhau à Brás', { protein: 'fish' }, ['Bacalhau']),
  ];
  it('puts name matches before ingredient-only matches, each by name key', () => {
    const m = searchRecipes(rows, { query: 'ARROZ' });
    expect(m.map((r) => r.content.name)).toEqual(['Arroz de pato', 'Salada']);
  });
  it('is accent and case insensitive', () => {
    expect(searchRecipes(rows, { query: 'bras' }).map((r) => r.content.name)).toEqual([
      'Bacalhau à Brás',
    ]);
  });
  it('returns every row by name key with no filter', () => {
    expect(searchRecipes(rows, {}).map((r) => r.nameKey)).toEqual(
      [...rows.map((r) => r.nameKey)].sort(),
    );
  });
  it('filters by stored and derived protein tags', () => {
    expect(searchRecipes(rows, { tag: 'soup' })).toHaveLength(1);
    expect(searchRecipes(rows, { tag: 'fish' }).map((r) => r.content.name)).toEqual([
      'Bacalhau à Brás',
    ]);
    expect(searchRecipes(rows, { tag: 'poultry', query: 'arroz' })).toHaveLength(1);
  });
  it('knows the searchable tags', () => {
    expect(isSearchTag('soup')).toBe(true);
    expect(isSearchTag('red-meat')).toBe(true);
    expect(isSearchTag('nope')).toBe(false);
  });
});

describe('searchPage (AC8)', () => {
  const many = Array.from({ length: 60 }, (_, k) => recipe(`Prato ${String(k).padStart(2, '0')}`));
  it('brief lists name and minutes, with next when more remain', () => {
    const p = searchPage(many, 0, 'brief', FOODS);
    const j = JSON.parse(p) as {
      v: number;
      total: number;
      from: number;
      next?: number;
      items: unknown[][];
    };
    expect(j).toMatchObject({ v: 1, total: 60, from: 0 });
    expect(j.items[0]).toEqual(['Prato 00', 30]);
    expect(j.next).toBe(j.items.length);
    expect(utf8Bytes(p)).toBeLessThanOrEqual(BRIEF_SEARCH_BYTES);
  });
  it('full pages carry details, at most 25', () => {
    const j = JSON.parse(searchPage(many, 0, 'full', FOODS)) as {
      items: Record<string, unknown>[];
      next: number;
    };
    expect(j.items).toHaveLength(FULL_SEARCH_PAGE);
    expect(j.next).toBe(FULL_SEARCH_PAGE);
    expect(j.items[0]).toEqual({
      name: 'Prato 00',
      totalMinutes: 30,
      effort: 'easy',
      meals: ['lunch'],
      tags: [],
      contains: [],
    });
  });
  it('an offset past the end gives no items and no next', () => {
    const j = JSON.parse(searchPage(many, 99, 'brief', FOODS)) as Record<string, unknown>;
    expect(j).toEqual({ v: 1, total: 60, from: 99, items: [] });
  });
  it('S1: pages cover every match exactly once', () => {
    fc.assert(
      fc.property(
        fc.array(fc.string({ minLength: 1, maxLength: 80 }), { maxLength: 40 }),
        (names) => {
          const rs = names.map((n, k) => recipe(`${n} ${String(k)}`));
          const seen: string[] = [];
          let from = 0;
          for (let guard = 0; guard < 100; guard++) {
            const j = JSON.parse(searchPage(rs, from, 'brief', FOODS)) as {
              items: [string, number][];
              next?: number;
            };
            seen.push(...j.items.map((i) => i[0]));
            if (j.next === undefined) break;
            from = j.next;
          }
          expect(seen).toEqual(rs.map((r) => r.content.name));
        },
      ),
      cfg,
    );
  });
  it('S2/S4: briefs stay within 610 bytes, hold one item, escape tags and round-trip names', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.oneof(
            fc.string({ maxLength: 80 }),
            fc.constant('<b>&>'),
            fc.string({ unit: 'binary', maxLength: 80 }),
          ),
          {
            minLength: 1,
            maxLength: 30,
          },
        ),
        fc.nat(5),
        (names, from) => {
          const rs = names.map((n) => recipe(n));
          const out = searchPage(rs, from, 'brief', FOODS);
          expect(out).not.toMatch(/[<>]/);
          expect(utf8Bytes(out)).toBeLessThanOrEqual(BRIEF_SEARCH_BYTES);
          const j = JSON.parse(out) as { total: number; items: [string, number][] };
          if (rs.length > from) expect(j.items.length).toBeGreaterThanOrEqual(1);
          expect(j.items.map((i) => i[0])).toEqual(
            rs.slice(from, from + j.items.length).map((r) => r.content.name),
          );
        },
      ),
      cfg,
    );
  });
  it('S2: a brief with more than one item is within the byte budget', () => {
    fc.assert(
      fc.property(
        fc.array(fc.string({ maxLength: 80 }), { minLength: 2, maxLength: 30 }),
        (names) => {
          const out = searchPage(
            names.map((n) => recipe(n)),
            0,
            'brief',
            FOODS,
          );
          const j = JSON.parse(out) as { items: unknown[] };
          if (j.items.length > 1) expect(utf8Bytes(out)).toBeLessThanOrEqual(BRIEF_SEARCH_BYTES);
        },
      ),
      cfg,
    );
  });
  it('S2: a lone worst-case item at the end of a long list still fits', () => {
    for (const name of ['<'.repeat(80), '\ud800'.repeat(80)]) {
      const rs = Array.from({ length: 800 }, (_, k) => recipe(k === 799 ? name : `P${String(k)}`));
      const out = searchPage(rs, 799, 'brief', FOODS);
      const j = JSON.parse(out) as { items: unknown[] };
      expect(j.items).toHaveLength(1);
      expect(utf8Bytes(out)).toBeLessThanOrEqual(BRIEF_SEARCH_BYTES);
    }
  });
  it('S3: the query ignores accents and case', () => {
    fc.assert(
      fc.property(fc.constantFrom('ã', 'é', 'ç', 'õ'), (ch) => {
        const rs = [recipe(`Pr${ch}to`)];
        expect(searchRecipes(rs, { query: `PR${ch.toUpperCase()}TO` })).toHaveLength(1);
      }),
      cfg,
    );
  });
});

describe('recipeBrief (AC9)', () => {
  const r = recipe(
    'Arroz de leite',
    { tags: ['soup'], bimby: { steps: ['x'], totalMinutes: 5, activeMinutes: 1 } },
    ['Leite', 'Sal'],
  );
  r.content = {
    ...r.content,
    ingredients: [
      { key: 'i1', name: 'Leite', qty: 1, unit: 'unit', foodId: 'leite' },
      { key: 'i2', name: 'Sal', qty: null, unit: 'g' },
    ],
  };
  it('counts and derives allergens', () => {
    expect(recipeBrief(r.content, FOODS)).toEqual({
      v: 1,
      name: 'Arroz de leite',
      servings: 2,
      meals: ['lunch'],
      totalMinutes: 30,
      activeMinutes: 10,
      effort: 'easy',
      protein: 'none',
      tags: ['soup'],
      contains: ['milk', 'lactose'],
      counts: { ingredients: 2, unlinked: 1, steps: 1 },
      bimby: true,
    });
  });
  it('full adds the input form content', () => {
    expect(recipeBrief(r.content, FOODS, true).content).toEqual(toRecipeInput(r.content, FOODS));
  });
  it('lists exist', () => {
    expect(RECIPE_TAGS.length + RECIPE_PROTEINS.length).toBeGreaterThan(0);
  });
});
