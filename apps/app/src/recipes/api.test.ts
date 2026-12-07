import { describe, expect, it, vi } from 'vitest';
import { R_FEIJOADA, R_SOPA, summaryOf } from '@/test/fake-recipes';
import {
  RecipesLoadError,
  RecipesParseError,
  createRecipesApi,
  parseRecipeDetail,
  parseRecipeList,
} from './api';

const wire = (r: typeof R_FEIJOADA) => ({
  recipe: {
    id: r.id,
    rev: r.rev,
    origin: r.origin,
    archived: r.archived,
    content: r.content,
    derived: { contains: r.derived.contains, coverage: 0.5 },
  },
});

describe('parseRecipeList (AC14)', () => {
  it('keeps documented keys only', () => {
    const out = parseRecipeList({ items: [{ ...summaryOf(R_SOPA), secret: 'x' }] });
    expect(out).toEqual([summaryOf(R_SOPA)]);
  });

  it.each([
    [{ items: [{ ...summaryOf(R_SOPA), effort: 'hard' }] }],
    [{ items: [{ ...summaryOf(R_SOPA), tags: ['nope'] }] }],
    [{ items: [{ ...summaryOf(R_SOPA), hasBimby: 'yes' }] }],
    [{ items: [{ ...summaryOf(R_SOPA), name: undefined }] }],
    [{ items: 'x' }],
    [null],
  ])('throws on malformed %#', (body) => {
    expect(() => parseRecipeList(body)).toThrow(RecipesParseError);
  });
});

describe('parseRecipeDetail (AC14)', () => {
  it('parses the full shape and drops coverage', () => {
    expect(parseRecipeDetail(wire(R_FEIJOADA))).toEqual(R_FEIJOADA);
  });

  it('fails closed on an unknown sensitivity', () => {
    const w = wire(R_FEIJOADA);
    w.recipe.derived.contains = ['gluten', 'kryptonite'] as never;
    expect(() => parseRecipeDetail(w)).toThrow(RecipesParseError);
  });

  it('throws on unknown equipment, unit, protein, missing field or wrong type', () => {
    const bad = (patch: Record<string, unknown>) => {
      const w = wire(R_FEIJOADA);
      Object.assign(w.recipe.content, patch);
      return () => parseRecipeDetail(w);
    };
    expect(bad({ equipment: ['toaster'] })).toThrow(RecipesParseError);
    expect(bad({ protein: 'tofu' })).toThrow(RecipesParseError);
    expect(bad({ ingredients: [{ key: 'k', name: 'n', qty: 1, unit: 'cup' }] })).toThrow(
      RecipesParseError,
    );
    expect(bad({ servings: '2' })).toThrow(RecipesParseError);
    expect(bad({ steps: undefined })).toThrow(RecipesParseError);
    expect(bad({ ingredients: [{ key: 'k', name: 'n', qty: -1, unit: 'g' }] })).toThrow(
      RecipesParseError,
    );
  });
});

describe('createRecipesApi', () => {
  const json = (body: unknown, status = 200) =>
    Promise.resolve(new Response(JSON.stringify(body), { status }));

  it('maps 404 to null, other failures to RecipesLoadError', async () => {
    const f = vi.fn<(u: string) => Promise<Response>>();
    const api = createRecipesApi(f);
    f.mockReturnValueOnce(json({ code: 'RECIPE_NOT_FOUND' }, 404));
    expect(await api.get('x')).toBeNull();
    f.mockReturnValueOnce(json({}, 503));
    await expect(api.list()).rejects.toMatchObject({ status: 503 });
    f.mockRejectedValueOnce(new Error('offline'));
    await expect(api.list()).rejects.toEqual(new RecipesLoadError(0));
    f.mockReturnValueOnce(Promise.resolve(new Response('not json', { status: 200 })));
    await expect(api.list()).rejects.toBeInstanceOf(RecipesParseError);
  });

  it('requests only the recipes endpoints, with no person id', async () => {
    const f = vi.fn<(u: string) => Promise<Response>>(() => json({ items: [] }));
    await createRecipesApi(f).list();
    f.mockReturnValueOnce(json(wire(R_SOPA)));
    await createRecipesApi(f).get('r-002');
    expect(f.mock.calls.map((c) => c[0])).toEqual(['/api/recipes', '/api/recipes/r-002']);
  });
});
