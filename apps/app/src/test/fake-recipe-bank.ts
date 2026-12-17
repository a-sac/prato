import { vi } from 'vitest';
import type { RecipeDetail } from '@/recipes/api';
import type { BankDetail, BankSummary, RecipeBankApi } from '@/recipes/bank-api';

/** Synthetic bank entries (shape of 027b's responses; never real data). */
export const B_SOPA: BankDetail = {
  id: 'sopa-de-teste',
  addedId: null,
  derived: { contains: [] },
  content: {
    v: 1,
    name: 'Sopa de teste',
    servings: 6,
    meals: ['lunch', 'dinner'],
    totalMinutes: 35,
    activeMinutes: 15,
    effort: 'easy',
    equipment: ['blender'],
    protein: 'none',
    tags: ['soup', 'vegan'],
    ingredients: [
      { key: 'i1', name: 'Batata', qty: 700, unit: 'g', foodId: 'batata-crua' },
      { key: 'i2', name: 'Sal', qty: null, unit: 'g', foodId: 'sal' },
    ],
    steps: ['Cozer a batata.', 'Triturar.'],
    bimby: {
      steps: ['Programar 20 min, 100 °C, velocidade lenta.'],
      totalMinutes: 30,
      activeMinutes: 10,
    },
    source: { label: 'Receita original Prato' },
  },
};

export const B_AVEIA: BankDetail = {
  id: 'aveia-de-teste',
  addedId: null,
  derived: { contains: ['gluten', 'milk', 'lactose'] },
  content: {
    v: 1,
    name: 'Aveia de teste',
    servings: 1,
    meals: [],
    totalMinutes: 5,
    activeMinutes: 5,
    effort: 'easy',
    equipment: [],
    protein: 'dairy',
    tags: ['breakfast', 'raw', 'vegetarian'],
    ingredients: [{ key: 'i1', name: 'Aveia', qty: 40, unit: 'g', foodId: 'flocos-de-aveia' }],
    steps: ['Misturar.'],
    source: { label: 'Receita original Prato' },
  },
};

export const B_LANCHE: BankDetail = {
  id: 'lanche-de-teste',
  addedId: null,
  derived: { contains: [] },
  content: {
    ...structuredClone(B_AVEIA.content),
    name: 'Lanche de teste',
    tags: ['snack', 'raw'],
  },
};

export function bankSummaryOf(d: BankDetail): BankSummary {
  const c = d.content;
  return {
    id: d.id,
    name: c.name,
    meals: [...c.meals],
    tags: [...c.tags],
    protein: c.protein,
    totalMinutes: c.totalMinutes,
    effort: c.effort,
    hasBimby: c.bimby !== undefined,
    contains: [...d.derived.contains],
    addedId: d.addedId,
  };
}

/**
 * Fake `RecipeBankApi`. `add` records the copy in `household` (the fake recipes' details) so the
 * detail screen can open it, and answers the same codes as the server for a repeat add.
 */
export function fakeRecipeBank(
  entries: BankDetail[] = [B_SOPA, B_AVEIA, B_LANCHE].map((e) => structuredClone(e)),
  household: RecipeDetail[] = [],
) {
  const list = vi.fn<RecipeBankApi['list']>(() => Promise.resolve(entries.map(bankSummaryOf)));
  const get = vi.fn<RecipeBankApi['get']>((id) =>
    Promise.resolve(structuredClone(entries.find((e) => e.id === id) ?? null)),
  );
  let seq = 0;
  const add = vi.fn<RecipeBankApi['add']>((bankId) => {
    const e = entries.find((x) => x.id === bankId);
    if (!e)
      return Promise.resolve({ ok: false, error: { status: 404, code: 'BANK_RECIPE_NOT_FOUND' } });
    if (e.addedId) {
      return Promise.resolve({
        ok: false,
        error: { status: 409, code: 'RECIPE_ALREADY_ADDED', id: e.addedId },
      });
    }
    seq += 1;
    const id = `r-bank-${String(seq)}`;
    household.push({
      id,
      rev: 1,
      origin: 'bank',
      archived: false,
      content: structuredClone(e.content),
      derived: { contains: [...e.derived.contains] },
    });
    e.addedId = id;
    return Promise.resolve({ ok: true, id });
  });
  return { list, get, add, entries };
}
