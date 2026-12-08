import { QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { markSignedOut } from '@/auth/continuation';
import { meKey } from '@/auth/session';
import { t } from '@/i18n';
import { createQueryClient } from '@/lib/query-client';
import type { RecipeSaveError, SaveResult } from '@/recipes/api';
import { createAppRouter } from '@/router';
import { FAKE_ME, fakeAuth } from '@/test/fake-auth';
import { fakeRecipes } from '@/test/fake-recipes';

// 026h: these suites cover the plain 026c/026e rows; the catalog autocomplete has its own suite.
vi.mock('@/recipes/use-food-index', () => ({ useFoodIndex: () => undefined }));

const axeOpts = { rules: { 'color-contrast': { enabled: false } } };
const E = (k: string) => t(`screens.recipes.editor.${k}` as never);

afterEach(() => {
  cleanup();
  markSignedOut(false);
  vi.restoreAllMocks();
  onlineManager.setOnline(true);
  document.title = '';
});

async function setup({
  recipes = fakeRecipes(),
  path = '/receitas/nova',
}: { recipes?: ReturnType<typeof fakeRecipes>; path?: string } = {}) {
  const queryClient = createQueryClient();
  const history = createMemoryHistory({ initialEntries: ['/hoje', path] });
  const router = createAppRouter({ history, queryClient, auth: fakeAuth(FAKE_ME), recipes });
  await router.load();
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await screen.findByRole('heading', { level: 1 });
  return { router, queryClient, recipes };
}

function at<T>(list: T[], i: number): T {
  const v = list[i];
  if (v === undefined) throw new Error(`no item ${String(i)}`);
  return v;
}

const user = () => userEvent.setup();
const field = (name: string) => at(screen.getAllByRole('textbox', { name }), 0);
const save = () => screen.getByRole('button', { name: E('save') });

async function fillMinimal(u: ReturnType<typeof user>, name = 'Arroz de teste') {
  await u.type(field('Nome'), name);
  await u.type(field(E('servings')), '2');
  await u.type(field(E('totalMinutes')), '40');
  await u.type(field(E('activeMinutes')), '15');
  await u.click(screen.getByRole('radio', { name: 'Fácil' }));
  await u.selectOptions(screen.getByRole('combobox', { name: E('protein') }), 'none');
  const ing = screen.getByRole('group', { name: 'Ingrediente 1' });
  await u.type(within(ing).getByRole('textbox', { name: 'Nome' }), 'Arroz');
  await u.type(within(ing).getByRole('textbox', { name: 'Quantidade' }), '200');
  await u.click(within(ing).getByRole('radio', { name: 'Não tem alergénios' }));
  await u.type(screen.getByRole('textbox', { name: 'Passo 1' }), 'Cozer.');
}

const fail = (error: RecipeSaveError): SaveResult => ({ ok: false, error });

describe('screen (AC2, AC3, AC5)', () => {
  it('has the back link, h1, title and the prefilled fields', async () => {
    await setup();
    expect(screen.getByRole('link', { name: 'Receitas' })).toHaveAttribute('href', '/receitas');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Nova receita');
    expect(document.title).toBe('Nova receita · Prato');
    expect(screen.getByRole('checkbox', { name: 'Almoço' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Jantar' })).toBeChecked();
    for (const r of screen.getAllByRole('radio', { name: /Fácil|Média|Trabalhosa/ })) {
      expect(r).not.toBeChecked();
    }
    expect(field('Nome')).toHaveAttribute('autocomplete', 'off');
    expect(field(E('servings'))).toHaveAttribute('inputmode', 'numeric');
    expect(field(E('servings'))).toHaveAccessibleDescription('Para quantas pessoas dá a receita.');
    const protein = screen.getByRole('combobox', { name: E('protein') });
    expect(within(protein).getAllByRole('option').map((o) => o.textContent)).toEqual([
      'Escolhe uma opção', 'Peixe', 'Marisco', 'Aves', 'Carne vermelha', 'Porco', 'Ovos',
      'Leguminosas', 'Laticínios', 'Sem proteína principal',
    ]); // prettier-ignore
    expect(protein).toHaveValue('');
    expect(screen.getByRole('textbox', { name: 'Passo 1' })).toHaveAttribute('rows', '3');
    expect(document.querySelector('form')).toHaveAttribute('novalidate');
    expect(screen.getAllByRole('button', { name: E('save') })).toHaveLength(1);
  });

  it('axe clean with errors shown', async () => {
    const u = user();
    await setup();
    await u.click(save());
    await waitFor(() => {
      expect(screen.getAllByText('Preenche este campo.').length).toBeGreaterThan(0);
    });
    expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
  });
});

describe('ingredients and steps (AC4, AC5)', () => {
  it('adds and removes rows with focus moves', async () => {
    const u = user();
    await setup();
    expect(screen.queryByRole('button', { name: 'Remover ingrediente' })).toBeNull();
    await u.click(screen.getByRole('button', { name: 'Adicionar ingrediente' }));
    const second = screen.getByRole('group', { name: 'Ingrediente 2' });
    expect(within(second).getByRole('textbox', { name: 'Nome' })).toHaveFocus();
    await u.click(screen.getByRole('button', { name: 'Adicionar ingrediente' }));
    const rows = screen.getAllByRole('group', { name: /^Ingrediente \d$/ });
    expect(rows).toHaveLength(3);
    // remove the first: focus the next row's Nome
    await u.click(within(at(rows, 0)).getByRole('button', { name: 'Remover ingrediente' }));
    const left = screen.getAllByRole('group', { name: /^Ingrediente \d$/ });
    expect(left).toHaveLength(2);
    expect(within(at(left, 0)).getByRole('textbox', { name: 'Nome' })).toHaveFocus();
    // remove the last: focus the add button
    await u.click(within(at(left, 1)).getByRole('button', { name: 'Remover ingrediente' }));
    expect(screen.getByRole('button', { name: 'Adicionar ingrediente' })).toHaveFocus();
  });

  it('q.b. hides the quantity and sends null; "Tem" reveals chips', async () => {
    const u = user();
    const { recipes } = await setup();
    await fillMinimal(u);
    const ing = screen.getByRole('group', { name: 'Ingrediente 1' });
    await u.selectOptions(within(ing).getByRole('combobox', { name: 'Unidade' }), 'qb');
    expect(within(ing).queryByRole('textbox', { name: 'Quantidade' })).toBeNull();
    expect(within(ing).queryByRole('group', { name: 'Alergénios que tem' })).toBeNull();
    await u.click(within(ing).getByRole('radio', { name: 'Tem alergénios' }));
    const chips = within(ing).getByRole('group', { name: 'Alergénios que tem' });
    await u.click(within(chips).getByRole('checkbox', { name: 'soja' }));
    await u.click(within(chips).getByRole('checkbox', { name: 'glúten' }));
    await u.click(save());
    await waitFor(() => {
      expect(recipes.create).toHaveBeenCalledTimes(1);
    });
    const body = recipes.create.mock.calls[0]?.[0] as { ingredients: unknown[] };
    expect(body.ingredients).toEqual([
      { key: 'i1', name: 'Arroz', qty: null, unit: 'g', contains: ['gluten', 'soy'] },
    ]);
  });

  it('adds and removes steps', async () => {
    const u = user();
    await setup();
    await u.click(screen.getByRole('button', { name: 'Adicionar passo' }));
    expect(screen.getByRole('textbox', { name: 'Passo 2' })).toHaveFocus();
    await u.click(at(screen.getAllByRole('button', { name: 'Remover passo' }), 1));
    expect(screen.getByRole('button', { name: 'Adicionar passo' })).toHaveFocus();
    expect(screen.queryByRole('button', { name: 'Remover passo' })).toBeNull();
  });
});

describe('validation before sending (AC7, AC8)', () => {
  it('blocks the request, shows inline errors and focuses the first in document order', async () => {
    const u = user();
    const { recipes } = await setup();
    await u.type(field(E('servings')), '1.000');
    await u.click(save());
    expect(recipes.create).not.toHaveBeenCalled();
    expect(field('Nome')).toHaveFocus();
    expect(field('Nome')).toHaveAccessibleDescription('Preenche este campo.');
    expect(field(E('servings'))).toHaveAccessibleDescription(
      /Escreve um número, por exemplo 250 ou 1,5\./,
    );
    expect(
      screen.getByRole('radio', { name: 'Fácil' }).closest('fieldset'),
    ).toHaveAccessibleDescription('Escolhe uma opção.');
    expect(screen.getByText('Adiciona pelo menos um ingrediente.')).toBeInTheDocument();
    expect(screen.getByText('Escreve pelo menos um passo.')).toBeInTheDocument();
    expect(field(E('servings'))).toHaveValue('1.000');
  });

  it('flags a "Tem" with no chips and keeps the typed values', async () => {
    const u = user();
    const { recipes } = await setup();
    await fillMinimal(u);
    const ing = screen.getByRole('group', { name: 'Ingrediente 1' });
    await u.click(within(ing).getByRole('radio', { name: 'Tem alergénios' }));
    await u.click(save());
    expect(recipes.create).not.toHaveBeenCalled();
    expect(
      screen.getByText('Escolhe pelo menos um alergénio ou «Não tem alergénios».'),
    ).toBeInTheDocument();
    expect(within(ing).getAllByRole('radio')[0]).toHaveFocus();
    expect(field('Nome')).toHaveValue('Arroz de teste');
  });

  it('active over total and out of bounds', async () => {
    const u = user();
    await setup();
    await fillMinimal(u);
    await u.clear(field(E('activeMinutes')));
    await u.type(field(E('activeMinutes')), '90');
    await u.clear(field(E('servings')));
    await u.type(field(E('servings')), '99');
    await u.click(save());
    expect(screen.getByText('Usa um número inteiro entre 1 e 50.')).toBeInTheDocument();
    expect(
      screen.getByText('O tempo de trabalho não pode ser maior do que o tempo total.'),
    ).toBeInTheDocument();
    expect(field(E('servings'))).toHaveFocus();
  });
});

describe('server outcomes (AC9, AC10)', () => {
  it('missingContains on the right row after a dropped blank row; focuses its first radio', async () => {
    const u = user();
    const recipes = fakeRecipes();
    recipes.create.mockResolvedValueOnce(
      fail({
        status: 400,
        code: 'INVALID_RECIPE',
        issues: [{ code: 'missingContains', path: 'ingredients[1].contains' }],
      }),
    );
    await setup({ recipes });
    await fillMinimal(u);
    await u.click(screen.getByRole('button', { name: 'Adicionar ingrediente' })); // blank row 2 (dropped)
    await u.click(screen.getByRole('button', { name: 'Adicionar ingrediente' }));
    const row3 = screen.getByRole('group', { name: 'Ingrediente 3' });
    await u.type(within(row3).getByRole('textbox', { name: 'Nome' }), 'Molho');
    await u.type(within(row3).getByRole('textbox', { name: 'Quantidade' }), '2');
    await u.click(save());
    // row 3 has no allergen choice: sent as ingredients[1]
    await waitFor(() => {
      expect(
        within(row3).getByText('Indica se este ingrediente tem alergénios.'),
      ).toBeInTheDocument();
    });
    expect(within(row3).getAllByRole('radio')[0]).toHaveFocus();
    expect(field('Nome')).toHaveValue('Arroz de teste');
  });

  it.each([
    [{ status: 409, code: 'RECIPE_LIMIT' }, 'Chegaste ao limite de 800 receitas da casa.'],
    [{ status: 413 }, 'A receita é demasiado grande para guardar. Encurta os passos.'],
    [{ status: 500 }, 'Não foi possível guardar a receita. Tenta outra vez.'],
    [{ status: 400, code: 'INVALID_BODY' }, 'Não foi possível guardar a receita. Tenta outra vez.'],
    ['network', 'Não foi possível guardar a receita. Tenta outra vez.'],
  ] as [RecipeSaveError, string][])('%j shows a notice and keeps values', async (error, text) => {
    const u = user();
    const recipes = fakeRecipes();
    recipes.create.mockResolvedValueOnce(fail(error));
    await setup({ recipes });
    await fillMinimal(u);
    await u.click(save());
    expect(await screen.findByRole('alert')).toHaveTextContent(text);
    expect(field('Nome')).toHaveValue('Arroz de teste');
    expect(save()).not.toHaveAttribute('aria-disabled');
  });

  it('RECIPE_NAME_TAKEN lands on Nome, focused', async () => {
    const u = user();
    const recipes = fakeRecipes();
    recipes.create.mockResolvedValueOnce(fail({ status: 409, code: 'RECIPE_NAME_TAKEN' }));
    await setup({ recipes });
    await fillMinimal(u);
    await u.click(save());
    await waitFor(() => {
      expect(field('Nome')).toHaveAccessibleDescription('Já há uma receita da casa com este nome.');
    });
    expect(field('Nome')).toHaveFocus();
  });

  it('removing a row clears its error, so a reused key does not bring it back', async () => {
    await setup();
    const u = user();
    const first = screen.getByRole('group', { name: 'Ingrediente 1' });
    await u.type(within(first).getByRole('textbox', { name: 'Quantidade' }), '200');
    await u.click(save());
    expect(within(first).getByText(E('issues.required'))).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: E('ingredients.add') }));
    await u.click(within(first).getByRole('button', { name: E('ingredients.remove') }));
    await u.click(screen.getByRole('button', { name: E('ingredients.add') }));
    for (const g of screen.getAllByRole('group', { name: /^Ingrediente \d+$/ })) {
      expect(within(g).queryByText(E('issues.required'))).not.toBeInTheDocument();
      expect(within(g).getByRole('textbox', { name: 'Nome' })).not.toHaveAttribute(
        'aria-invalid',
        'true',
      );
    }
  });

  it('401 invalidates me', async () => {
    const u = user();
    const recipes = fakeRecipes();
    recipes.create.mockResolvedValueOnce(fail({ status: 401 }));
    const { queryClient } = await setup({ recipes });
    const spy = vi.spyOn(queryClient, 'invalidateQueries');
    await fillMinimal(u);
    await u.click(save());
    await waitFor(() => {
      expect(spy).toHaveBeenCalledWith({ queryKey: meKey });
    });
  });

  it('a double submit sends once, and the button reads "A guardar…"', async () => {
    const u = user();
    const recipes = fakeRecipes();
    let release: (r: SaveResult) => void = () => undefined;
    recipes.create.mockReturnValueOnce(
      new Promise<SaveResult>((r) => {
        release = r;
      }),
    );
    await setup({ recipes });
    await fillMinimal(u);
    await u.click(save());
    const busy = screen.getByRole('button', { name: 'A guardar…' });
    expect(busy).toHaveAttribute('aria-disabled', 'true');
    await u.click(busy);
    expect(recipes.create).toHaveBeenCalledTimes(1);
    release(fail('network'));
    await screen.findByRole('alert');
  });

  it('201 invalidates recipes, replaces the route and shows "Receita guardada." on the detail', async () => {
    const u = user();
    const { router, queryClient, recipes } = await setup();
    const spy = vi.spyOn(queryClient, 'invalidateQueries');
    await fillMinimal(u);
    // Record the status region's text each time a status node is present in a mutation.
    const seen: string[] = [];
    const observer = new MutationObserver(() => {
      for (const el of document.querySelectorAll('[role=status]')) seen.push(el.textContent);
    });
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    await u.click(save());
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/receitas/r-new-1');
    });
    await screen.findByText('Receita guardada.');
    observer.disconnect();
    // The region was in the DOM empty before its text appeared.
    expect(seen).toContain('');
    expect(seen.indexOf('')).toBeLessThan(seen.findIndex((x) => x.includes('Receita guardada.')));
    expect(spy).toHaveBeenCalledWith({ queryKey: ['recipes'] });
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Arroz de teste' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Receita guardada.').closest('[role=status]')).not.toBeNull();
    expect(recipes.create.mock.calls[0]).toHaveLength(1);
    expect(Object.keys(recipes.create.mock.calls[0]?.[0] as object).sort()).toEqual(
      ['activeMinutes', 'effort', 'equipment', 'ingredients', 'meals', 'name', 'protein', 'servings', 'steps', 'tags', 'totalMinutes', 'v'],
    ); // prettier-ignore
    router.history.back();
    await waitFor(() => {
      expect(router.state.location.pathname).not.toBe('/receitas/nova');
    });
  });
});

describe('offline (AC11)', () => {
  it('disables saving with a visible hint, keeps values, recovers online', async () => {
    const u = user();
    const { recipes } = await setup();
    await fillMinimal(u);
    onlineManager.setOnline(false);
    const hint = await screen.findByText('Sem ligação. Liga-te à internet para guardar.');
    expect(save()).toHaveAttribute('aria-disabled', 'true');
    expect(save()).toHaveAccessibleDescription(hint.textContent);
    await u.click(save());
    expect(recipes.create).not.toHaveBeenCalled();
    expect(field('Nome')).toHaveValue('Arroz de teste');
    onlineManager.setOnline(true);
    await waitFor(() => {
      expect(screen.queryByText('Sem ligação. Liga-te à internet para guardar.')).toBeNull();
    });
    await u.click(save());
    await waitFor(() => {
      expect(recipes.create).toHaveBeenCalledTimes(1);
    });
  });
});

describe('entry (AC1)', () => {
  it('list with recipes has the sticky link; empty state has the link as action', async () => {
    await setup({ path: '/receitas' });
    const link = await screen.findByRole('link', { name: 'Adicionar receita' });
    expect(link).toHaveAttribute('href', '/receitas/nova');
    expect(link).toHaveClass('min-h-11', 'w-full');
    cleanup();
    await setup({ recipes: fakeRecipes([]), path: '/receitas' });
    const empty = await screen.findByRole('link', { name: 'Adicionar receita' });
    expect(empty).toHaveAttribute('href', '/receitas/nova');
    for (const l of within(screen.getByRole('navigation')).getAllByRole('link')) {
      expect(l).not.toHaveAttribute('aria-current');
    }
  });
});
