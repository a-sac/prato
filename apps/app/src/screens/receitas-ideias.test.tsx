import { QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { markSignedOut } from '@/auth/continuation';
import { t } from '@/i18n';
import { createQueryClient } from '@/lib/query-client';
import { RecipesLoadError } from '@/recipes/api';
import type { RecipeDetail } from '@/recipes/api';
import type { BankAddResult } from '@/recipes/bank-api';
import { createAppRouter } from '@/router';
import { FAKE_ME, fakeAuth } from '@/test/fake-auth';
import { B_AVEIA, B_SOPA, fakeRecipeBank } from '@/test/fake-recipe-bank';
import { R_SOPA, fakeRecipes } from '@/test/fake-recipes';

const axeOpts = { rules: { 'color-contrast': { enabled: false } } };
const B = (k: string, v?: Record<string, string | number>) =>
  t(`screens.recipes.bank.${k}` as never, v);

afterEach(() => {
  cleanup();
  markSignedOut(false);
  vi.restoreAllMocks();
  onlineManager.setOnline(true);
  window.localStorage.clear();
});

async function setup({
  path = '/receitas/ideias',
  household = [] as RecipeDetail[],
  bank = fakeRecipeBank(undefined, household),
}: { path?: string; household?: RecipeDetail[]; bank?: ReturnType<typeof fakeRecipeBank> } = {}) {
  const recipes = fakeRecipes(household);
  const queryClient = createQueryClient();
  const history = createMemoryHistory({ initialEntries: ['/hoje', path] });
  const router = createAppRouter({
    history,
    queryClient,
    auth: fakeAuth(FAKE_ME),
    recipes,
    recipeBank: bank,
  });
  await router.load();
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await screen.findByRole('heading', { level: 1 });
  return { router, bank, recipes, household };
}

const axeClean = async () => {
  expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
};

describe('list (AC11)', () => {
  it('shows the title, a count and the entries, and is axe clean', async () => {
    await setup();
    expect(screen.getByRole('heading', { level: 1, name: B('title') })).toBeInTheDocument();
    await screen.findByText(B('count.other', { n: 3 }));
    const list = screen.getByRole('list', { name: B('listLabel') });
    expect(within(list).getAllByRole('link')).toHaveLength(3);
    for (const l of within(list).getAllByRole('link')) expect(l).toHaveClass('min-h-11');
    await axeClean();
  });

  it('filters by meal with a labelled radio group', async () => {
    await setup();
    await screen.findByText(B('count.other', { n: 3 }));
    const group = screen.getByRole('group', { name: B('mealLegend') });
    expect(within(group).getAllByRole('radio')).toHaveLength(4);
    expect(within(group).getByRole('radio', { name: B('meal.all') })).toBeChecked();
    await userEvent.click(within(group).getByRole('radio', { name: B('meal.breakfast') }));
    expect(await screen.findByText(B('found.one'))).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: new RegExp(B_AVEIA.content.name) }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: new RegExp(B_SOPA.content.name) })).toBeNull();
    await userEvent.click(within(group).getByRole('radio', { name: B('meal.main') }));
    expect(screen.getByRole('link', { name: new RegExp(B_SOPA.content.name) })).toBeInTheDocument();
    await userEvent.click(within(group).getByRole('radio', { name: B('meal.snack') }));
    expect(screen.getByText(B('found.one'))).toBeInTheDocument();
  });

  it('searches by name ignoring accents and says when nothing matches', async () => {
    await setup();
    await screen.findByText(B('count.other', { n: 3 }));
    await userEvent.type(screen.getByLabelText(B('search')), 'SOPA');
    expect(await screen.findByText(B('found.one'))).toBeInTheDocument();
    await userEvent.clear(screen.getByLabelText(B('search')));
    await userEvent.type(screen.getByLabelText(B('search')), 'zzz');
    expect(await screen.findByText(B('noMatch'))).toBeInTheDocument();
  });

  it('marks entries the household already has', async () => {
    const bank = fakeRecipeBank();
    for (const e of bank.entries.slice(0, 1)) e.addedId = 'r-1';
    await setup({ bank });
    await screen.findByText(B('count.other', { n: 3 }));
    expect(screen.getAllByText(B('inHouse'))).toHaveLength(1);
  });

  it('shows the error state with retry when the list fails', async () => {
    const bank = fakeRecipeBank();
    bank.list
      .mockRejectedValueOnce(new RecipesLoadError(503))
      .mockRejectedValueOnce(new RecipesLoadError(503));
    await setup({ bank });
    await screen.findByText(t('states.error.body'), {}, { timeout: 4000 });
    await userEvent.click(screen.getByRole('button', { name: t('states.error.retry') }));
    await screen.findByText(B('count.other', { n: 3 }));
  });
});

describe('entry points (AC11)', () => {
  it('Receitas links to the ideas, also in the empty state', async () => {
    await setup({ path: '/receitas', household: [] });
    const link = await screen.findByRole('link', { name: B('emptyAction') });
    expect(link).toHaveAttribute('href', '/receitas/ideias');
    expect(link).toHaveClass('min-h-11');
  });

  it('Receitas with recipes has the secondary link', async () => {
    await setup({ path: '/receitas', household: [structuredClone(R_SOPA)] });
    const link = await screen.findByRole('link', { name: B('link') });
    expect(link).toHaveAttribute('href', '/receitas/ideias');
    expect(link).toHaveClass('min-h-11');
  });
});

describe('detail and add (AC11)', () => {
  it('shows the recipe read-only, the robot note and an add button', async () => {
    await setup({ path: '/receitas/ideias/sopa-de-teste' });
    expect(
      await screen.findByRole('heading', { level: 1, name: B_SOPA.content.name }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: B('add') })).toBeInTheDocument();
    expect(screen.getByText(B('robotNote'))).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: t('screens.recipes.edit') })).toBeNull();
    expect(screen.queryByRole('button', { name: t('screens.recipes.remove') })).toBeNull();
    await axeClean();
  });

  it('has no robot note without a robot variant', async () => {
    await setup({ path: '/receitas/ideias/aveia-de-teste' });
    await screen.findByRole('heading', { level: 1, name: B_AVEIA.content.name });
    expect(screen.queryByText(B('robotNote'))).toBeNull();
  });

  it('adds, lands on the household recipe with the status, and the ideas show it as added', async () => {
    const { router, bank } = await setup({ path: '/receitas/ideias/sopa-de-teste' });
    await userEvent.click(await screen.findByRole('button', { name: B('add') }));
    await screen.findByRole('heading', { level: 1, name: B_SOPA.content.name });
    expect(router.state.location.pathname).toBe('/receitas/r-bank-1');
    await waitFor(() => {
      expect(screen.getAllByRole('status').some((e) => e.textContent === B('added'))).toBe(true);
    });
    expect(bank.add).toHaveBeenCalledExactlyOnceWith('sopa-de-teste');
    await act(async () => {
      await router.navigate({
        to: '/receitas/ideias/$bankId',
        params: { bankId: 'sopa-de-teste' },
      });
    });
    expect(await screen.findByText(B('inHouse'))).toBeInTheDocument();
    const view = screen.getByRole('link', { name: B('viewRecipe') });
    expect(view).toHaveAttribute('href', '/receitas/r-bank-1');
    expect(screen.queryByRole('button', { name: B('add') })).toBeNull();
  });

  it.each<[string, BankAddResult, string]>([
    [
      '409 already added',
      { ok: false, error: { status: 409, code: 'RECIPE_ALREADY_ADDED', id: 'r-1' } },
      'errors.alreadyAdded',
    ],
    [
      '409 name taken',
      { ok: false, error: { status: 409, code: 'RECIPE_NAME_TAKEN' } },
      'errors.nameTaken',
    ],
    ['409 limit', { ok: false, error: { status: 409, code: 'RECIPE_LIMIT' } }, 'errors.limit'],
    [
      '404',
      { ok: false, error: { status: 404, code: 'BANK_RECIPE_NOT_FOUND' } },
      'errors.notFound',
    ],
    ['network', { ok: false, error: 'network' }, 'errors.generic'],
    ['unknown code', { ok: false, error: { status: 500, code: 'WHATEVER' } }, 'errors.generic'],
  ])('maps %s to neutral copy and stays put', async (_n, result, key) => {
    const bank = fakeRecipeBank();
    bank.add.mockResolvedValueOnce(result);
    const { router } = await setup({ path: '/receitas/ideias/sopa-de-teste', bank });
    await userEvent.click(await screen.findByRole('button', { name: B('add') }));
    expect(await screen.findByText(B(key))).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/receitas/ideias/sopa-de-teste');
  });

  it('offline: add is aria-disabled, hinted and sends nothing', async () => {
    const { bank } = await setup({ path: '/receitas/ideias/sopa-de-teste' });
    const btn = await screen.findByRole('button', { name: B('add') });
    act(() => {
      onlineManager.setOnline(false);
    });
    expect(btn).toHaveAttribute('aria-disabled', 'true');
    expect(btn).toHaveAccessibleDescription(`${B('copyHint')} ${B('offline')}`);
    await userEvent.click(btn);
    expect(bank.add).not.toHaveBeenCalled();
  });

  it('answers a missing idea with a neutral not-found and a way back', async () => {
    await setup({ path: '/receitas/ideias/nao-existe' });
    expect(
      await screen.findByRole('heading', { level: 1, name: B('notFound.title') }),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: B('notFound.link') })).toHaveAttribute(
      'href',
      '/receitas/ideias',
    );
  });
});
