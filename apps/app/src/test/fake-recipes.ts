import { vi } from 'vitest';
import type { RecipeDetail, RecipeSummary, RecipesApi } from '@/recipes/api';

/** Synthetic recipes (shape of 026a's responses; never real data). */
export const R_FEIJOADA: RecipeDetail = {
  id: 'r-001',
  rev: 1,
  origin: 'own',
  archived: false,
  derived: { contains: ['gluten', 'soy'] },
  content: {
    v: 1,
    name: 'Feijoada teste',
    servings: 2,
    meals: ['lunch', 'dinner'],
    totalMinutes: 90,
    activeMinutes: 20,
    effort: 'medium',
    equipment: ['oven', 'bimby'],
    protein: 'legumes',
    tags: ['stewed'],
    ingredients: [
      { key: 'i1', name: 'Arroz cru', qty: 200, unit: 'g' },
      { key: 'i2', name: 'Leite', qty: 250, unit: 'ml' },
      { key: 'i3', name: 'Cebola', qty: 1.5, unit: 'unit' },
      { key: 'i4', name: 'Sal', qty: null, unit: 'g' },
    ],
    steps: ['Cozer o feijão.\nJuntar tudo.', 'Servir.'],
    bimby: { steps: ['Bimby: programar 30 min.'], totalMinutes: 45, activeMinutes: 10 },
    notes: 'Fica melhor no dia seguinte.',
    source: { label: 'Caderno', url: 'https://example.com/receita' },
  },
};

export const R_SOPA: RecipeDetail = {
  id: 'r-002',
  rev: 1,
  origin: 'own',
  archived: false,
  derived: { contains: [] },
  content: {
    v: 1,
    name: 'Sopa simples',
    servings: 1,
    meals: ['dinner'],
    totalMinutes: 30,
    activeMinutes: 30,
    effort: 'easy',
    equipment: [],
    protein: 'none',
    tags: ['soup'],
    ingredients: [{ key: 'i1', name: 'Courgette', qty: 300, unit: 'g' }],
    steps: ['Cozer.'],
  },
};

export function summaryOf(r: RecipeDetail): RecipeSummary {
  return {
    id: r.id,
    name: r.content.name,
    tags: [...r.content.tags],
    totalMinutes: r.content.totalMinutes,
    effort: r.content.effort,
    hasBimby: r.content.bimby !== undefined,
    origin: r.origin,
    rev: r.rev,
  };
}

/**
 * Fake `RecipesApi`; `get` answers `null` (404) for an unknown id. `create` records the content it
 * was given, stores it as a new recipe (`r-new-N`) and answers 201.
 */
export function fakeRecipes(
  details: RecipeDetail[] = [R_FEIJOADA, R_SOPA].map((d) => structuredClone(d)),
) {
  const list = vi.fn<RecipesApi['list']>(() => Promise.resolve(details.map(summaryOf)));
  const get = vi.fn<RecipesApi['get']>((id) =>
    Promise.resolve(structuredClone(details.find((d) => d.id === id) ?? null)),
  );
  let seq = 0;
  const create = vi.fn<RecipesApi['create']>((content) => {
    seq += 1;
    const id = `r-new-${String(seq)}`;
    const c = structuredClone(content) as RecipeDetail['content'];
    const contains = [...new Set(c.ingredients.flatMap((i) => i.contains ?? []))];
    details.push({ id, rev: 1, origin: 'own', archived: false, content: c, derived: { contains } });
    return Promise.resolve({ ok: true, id, rev: 1 });
  });
  const update = vi.fn<RecipesApi['update']>((id, content, rev) => {
    const d = details.find((x) => x.id === id);
    if (!d) return Promise.resolve({ ok: false, error: { status: 404 } });
    if (d.archived) {
      return Promise.resolve({ ok: false, error: { status: 409, code: 'RECIPE_ARCHIVED' } });
    }
    if (d.rev !== rev) {
      return Promise.resolve({ ok: false, error: { status: 409, code: 'RECIPE_STALE' } });
    }
    const c = structuredClone(content) as RecipeDetail['content'];
    d.content = c;
    d.rev += 1;
    d.derived = { contains: [...new Set(c.ingredients.flatMap((i) => i.contains ?? []))] };
    return Promise.resolve({ ok: true, rev: d.rev });
  });
  const norm = (n: string) => n.trim().replace(/\s+/g, ' ').toLowerCase();
  const archive = vi.fn<RecipesApi['archive']>((id) => {
    const d = details.find((x) => x.id === id);
    if (!d) return Promise.resolve({ ok: false, error: { status: 404 } });
    d.archived = true;
    return Promise.resolve({ ok: true });
  });
  const restore = vi.fn<RecipesApi['restore']>((id) => {
    const d = details.find((x) => x.id === id);
    if (!d) return Promise.resolve({ ok: false, error: { status: 404 } });
    if (
      d.archived &&
      details.some((x) => x !== d && !x.archived && norm(x.content.name) === norm(d.content.name))
    ) {
      return Promise.resolve({ ok: false, error: { status: 409, code: 'RECIPE_NAME_TAKEN' } });
    }
    d.archived = false;
    return Promise.resolve({ ok: true, rev: d.rev });
  });
  // `list` hides archived rows, as 026a does.
  list.mockImplementation(() => Promise.resolve(details.filter((d) => !d.archived).map(summaryOf)));
  return { list, get, create, update, archive, restore } satisfies RecipesApi;
}
