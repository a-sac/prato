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
import { RecipesLoadError } from '@/recipes/api';
import type { RecipeDetail, RecipesApi } from '@/recipes/api';
import { createAppRouter } from '@/router';
import { FAKE_ME, fakeAuth } from '@/test/fake-auth';
import { R_FEIJOADA, R_SOPA, fakeRecipes } from '@/test/fake-recipes';

const axeOpts = { rules: { 'color-contrast': { enabled: false } } };
const BIMBY_KEY = 'prato.recipes.bimbySteps';

afterEach(() => {
  cleanup();
  markSignedOut(false);
  vi.restoreAllMocks();
  onlineManager.setOnline(true);
  window.localStorage.clear();
  document.title = '';
});

async function setup({
  recipes = fakeRecipes(),
  path = '/receitas',
}: { recipes?: RecipesApi; path?: string } = {}) {
  const queryClient = createQueryClient();
  const history = createMemoryHistory({ initialEntries: ['/hoje', path] });
  const auth = fakeAuth(FAKE_ME);
  const router = createAppRouter({ history, queryClient, auth, recipes });
  await router.load();
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await screen.findByRole('heading', { level: 1 });
  return { router, queryClient, recipes, auth };
}

const h1 = () => screen.getByRole('heading', { level: 1 });
const axeClean = async () => {
  expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
};
const withRecipe = (patch: (r: RecipeDetail) => RecipeDetail) =>
  fakeRecipes([patch(structuredClone(R_FEIJOADA))]);

describe('entry (AC1)', () => {
  it('Eu has the row after Preferências alimentares and before Ligar ao Claude, no tab is current on /receitas', async () => {
    const { router } = await setup({ path: '/eu' });
    const main = within(screen.getByRole('main'));
    const links = main.getAllByRole('link').map((l) => l.textContent);
    const at = links.indexOf(t('screens.recipes.row'));
    expect(links[at - 1]).toBe(t('screens.prefs.row'));
    expect(links[at + 1]).toBe(t('screens.claude.row'));
    const row = main.getByRole('link', { name: t('screens.recipes.row') });
    expect(row).toHaveClass('min-h-11');
    await userEvent.click(row);
    await screen.findByRole('heading', { level: 1, name: t('screens.recipes.title') });
    expect(router.state.location.pathname).toBe('/receitas');
    const nav = screen.getByRole('navigation');
    for (const l of within(nav).getAllByRole('link')) {
      expect(l).not.toHaveAttribute('aria-current');
    }
  });

  it('Semana links to the list', async () => {
    await setup({ path: '/semana' });
    const link = screen.getByRole('link', { name: t('screens.recipes.weekLink') });
    expect(link).toHaveAttribute('href', '/receitas');
    expect(link).toHaveClass('min-h-11');
  });
});

describe('list (AC2-AC4)', () => {
  it('renders the title, rows in server order and meta', async () => {
    await setup();
    await screen.findByRole('list', { name: t('screens.recipes.listLabel') });
    expect(h1()).toHaveTextContent(t('screens.recipes.title'));
    expect(document.title).toBe(t('shell.pageTitle', { page: t('screens.recipes.title') }));
    const rows = within(
      screen.getByRole('list', { name: t('screens.recipes.listLabel') }),
    ).getAllByRole('link');
    expect(rows.map((r) => r.getAttribute('href'))).toEqual(['/receitas/r-001', '/receitas/r-002']);
    expect(rows[0]).toHaveTextContent('Feijoada teste');
    expect(rows[0]).toHaveTextContent('1 h 30 min · Média · Bimby');
    expect(rows[1]).toHaveTextContent('30 min · Fácil');
    expect(rows[1]).not.toHaveTextContent('Bimby');
    for (const r of rows) expect(r).toHaveClass('min-h-11');
    await axeClean();
  });

  it('searches accent-insensitively with a persistent status line', async () => {
    await setup();
    await screen.findByRole('list', { name: t('screens.recipes.listLabel') });
    const field = screen.getByLabelText(t('screens.recipes.search'));
    expect(field).toHaveAttribute('type', 'search');
    expect(field).toHaveAttribute('enterkeyhint', 'search');
    expect(field).toHaveAttribute('autocomplete', 'off');
    const count = () => screen.getAllByRole('status').map((s) => s.textContent);
    expect(count()).toContain('2 receitas');
    await userEvent.type(field, 'FEIJÓ');
    expect(count()).toContain('1 receita encontrada');
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    await userEvent.clear(field);
    await userEvent.type(field, 'xyz');
    expect(count()).toContain(t('screens.recipes.noMatch'));
    expect(screen.queryAllByRole('listitem')).toHaveLength(0);
    await userEvent.clear(field);
    await userEvent.type(field, '   ');
    expect(count()).toContain('2 receitas');
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
  });

  it('count copy for one recipe', async () => {
    await setup({ recipes: fakeRecipes([R_SOPA]) });
    await screen.findByText('1 receita');
  });

  it('empty state without a search field', async () => {
    await setup({ recipes: fakeRecipes([]) });
    await screen.findByText(t('screens.recipes.emptyTitle'));
    expect(screen.getByText(t('screens.recipes.emptyBody'))).toBeInTheDocument();
    expect(screen.queryByLabelText(t('screens.recipes.search'))).toBeNull();
  });
});

describe('focus on navigation (AC2, AC5, AC12)', () => {
  it('focuses the h1 of the list, the detail and the not-found state', async () => {
    const { router } = await setup({ path: '/eu' });
    await router.navigate({ to: '/receitas' });
    await screen.findByRole('list', { name: t('screens.recipes.listLabel') });
    await waitFor(() => {
      expect(h1()).toHaveFocus();
    });
    await router.navigate({ to: '/receitas/$id', params: { id: 'r-001' } });
    await screen.findByRole('heading', { level: 1, name: 'Feijoada teste' });
    await waitFor(() => {
      expect(h1()).toHaveFocus();
    });
    await router.navigate({ to: '/receitas/$id', params: { id: 'desconhecida' } });
    const heading = await screen.findByRole('heading', {
      level: 1,
      name: t('screens.recipes.notFound.title'),
    });
    await waitFor(() => {
      expect(heading).toHaveFocus();
    });
  });
});

describe('detail (AC5-AC10)', () => {
  it('summary, allergens, ingredients, notes and source', async () => {
    await setup({ path: '/receitas/r-001' });
    await screen.findByRole('heading', { level: 1, name: 'Feijoada teste' });
    expect(document.title).toBe(t('shell.pageTitle', { page: 'Feijoada teste' }));
    const back = screen.getByRole('link', { name: t('screens.recipes.back') });
    expect(back).toHaveAttribute('href', '/receitas');
    const dl = document.querySelector('dl');
    expect(dl?.textContent).toContain('Para 2 pessoas');
    expect(dl?.textContent).toContain('1 h 30 min no total · 20 min de trabalho');
    expect(dl?.textContent).toContain('Média');
    expect(dl?.textContent).toContain('Forno e Bimby');
    expect(screen.getByText('Contém: glúten e soja.')).toBeInTheDocument();
    expect(screen.getByText(t('screens.recipes.allergens.note'))).toBeInTheDocument();
    const section = screen.getByRole('region', { name: t('screens.recipes.ingredients.title') });
    const items = within(section).getAllByRole('listitem');
    expect(items.map((i) => i.textContent)).toEqual([
      '200 g Arroz cru',
      '250 ml Leite',
      '1,5 un. Cebola',
      'Sal q.b.',
    ]);
    expect(items[0]?.querySelector('strong')?.textContent).toBe('200 g');
    expect(items[3]?.querySelector('strong')?.textContent).toBe('q.b.');
    expect(screen.getByText('Fica melhor no dia seguinte.')).toBeInTheDocument();
    const link = screen.getByRole('link', { name: /Caderno/ });
    expect(link).toHaveAttribute('href', 'https://example.com/receita');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(link).toHaveTextContent(t('screens.recipes.opensNew'));
    expect(link).toHaveTextContent('(example.com)');
    await axeClean();
  });

  it('empty allergens, no equipment, single serving, non-https source as text', async () => {
    await setup({
      path: '/receitas/r-001',
      recipes: withRecipe((r) => ({
        ...r,
        derived: { contains: [] },
        content: {
          ...r.content,
          servings: 1,
          equipment: [],
          bimby: undefined as never,
          source: { label: 'Livro', url: 'http://example.com' },
        },
      })),
    });
    await screen.findByRole('heading', { level: 1, name: 'Feijoada teste' });
    expect(screen.getByText(t('screens.recipes.allergens.none'))).toBeInTheDocument();
    expect(screen.getByText(t('screens.recipes.summary.servingsOne'))).toBeInTheDocument();
    expect(screen.getByText(t('screens.recipes.summary.noEquipment'))).toBeInTheDocument();
    expect(screen.getByText('Fonte: Livro')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Livro/ })).toBeNull();
    expect(screen.queryByRole('switch')).toBeNull();
  });

  it('a source link always shows its destination host next to the label (035a2)', async () => {
    await setup({
      path: '/receitas/r-001',
      recipes: withRecipe((r) => ({
        ...r,
        origin: 'claude',
        content: {
          ...r.content,
          source: { label: 'Receita original', url: 'https://other.example.net/x?y=1' },
        },
      })),
    });
    await screen.findByRole('heading', { level: 1, name: 'Feijoada teste' });
    const link = screen.getByRole('link', { name: /Receita original/ });
    expect(link).toHaveAttribute('href', 'https://other.example.net/x?y=1');
    expect(link).toHaveTextContent('Receita original (other.example.net)');
  });

  it('Bimby switch swaps steps and times and is remembered per device', async () => {
    await setup({ path: '/receitas/r-001' });
    const sw = await screen.findByRole('switch', { name: t('screens.recipes.steps.bimby') });
    expect(sw).toHaveAccessibleDescription(t('screens.recipes.steps.bimbyHint'));
    expect(sw).not.toBeChecked();
    expect(screen.getByText('Servir.')).toBeInTheDocument();
    await userEvent.click(sw);
    expect(screen.getByText('Bimby: programar 30 min.')).toBeInTheDocument();
    expect(screen.queryByText('Servir.')).toBeNull();
    expect(document.querySelector('dl')?.textContent).toContain('45 min no total · 10 min');
    expect(window.localStorage.getItem(BIMBY_KEY)).toBe('1');
    await userEvent.click(sw);
    expect(window.localStorage.getItem(BIMBY_KEY)).toBe('0');
  });

  it('starts on when remembered; throwing storage means off', async () => {
    window.localStorage.setItem(BIMBY_KEY, '1');
    await setup({ path: '/receitas/r-001' });
    expect(await screen.findByRole('switch')).toBeChecked();
    cleanup();
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied');
    });
    await setup({ path: '/receitas/r-001' });
    const sw = await screen.findByRole('switch');
    expect(sw).not.toBeChecked();
    await userEvent.click(sw);
    expect(sw).toBeChecked();
  });

  it('archived renders read-only with a notice', async () => {
    await setup({
      path: '/receitas/r-001',
      recipes: withRecipe((r) => ({ ...r, archived: true })),
    });
    await screen.findByText(t('screens.recipes.archived'));
    expect(screen.getByRole('heading', { level: 1, name: 'Feijoada teste' })).toBeInTheDocument();
  });

  it('every allergen in contains is shown', async () => {
    await setup({
      path: '/receitas/r-001',
      recipes: withRecipe((r) => ({
        ...r,
        derived: { contains: ['gluten', 'crustaceans', 'lactose'] },
      })),
    });
    await screen.findByText('Contém: glúten, crustáceos e lactose.');
  });
});

describe('not found, loading, errors (AC12, AC13)', () => {
  it('404 shows the not-found state with a link', async () => {
    await setup({ path: '/receitas/desconhecida' });
    const heading = await screen.findByRole('heading', {
      level: 1,
      name: t('screens.recipes.notFound.title'),
    });
    expect(screen.getByText(t('screens.recipes.notFound.body'))).toBeInTheDocument();
    const link = screen.getByRole('link', { name: t('screens.recipes.notFound.link') });
    expect(link).toHaveAttribute('href', '/receitas');
    expect(link).toHaveClass('min-h-11');
    expect(heading).toBeInTheDocument();
  });

  it('skeleton only after 300 ms; the h1 reads "Receita" until loaded', async () => {
    let resolve: (v: RecipeDetail) => void = () => undefined;
    const recipes = fakeRecipes();
    recipes.get.mockImplementation(() => new Promise((r) => (resolve = r)));
    await setup({ recipes, path: '/receitas/r-001' });
    expect(h1()).toHaveTextContent(t('screens.recipes.detailLoading'));
    expect(screen.queryByText(t('states.loading'))).toBeNull();
    await screen.findByText(t('states.loading'), {}, { timeout: 1500 });
    resolve(structuredClone(R_FEIJOADA));
    await screen.findByRole('heading', { level: 1, name: 'Feijoada teste' });
  });

  it('a 5xx shows the error state; retry refetches', async () => {
    const recipes = fakeRecipes();
    recipes.list
      .mockRejectedValueOnce(new RecipesLoadError(503))
      .mockRejectedValueOnce(new RecipesLoadError(503));
    await setup({ recipes });
    await screen.findByText(t('states.error.body'), {}, { timeout: 4000 });
    await userEvent.click(screen.getByRole('button', { name: t('states.error.retry') }));
    await screen.findByRole('list', { name: t('screens.recipes.listLabel') });
  });

  it('an unknown sensitivity is an error state, never a shorter list', async () => {
    const { createRecipesApi } = await import('@/recipes/api');
    const body = {
      recipe: {
        id: 'r-001',
        rev: 1,
        origin: 'own',
        archived: false,
        content: R_FEIJOADA.content,
        derived: { contains: ['gluten', 'kryptonite'] },
      },
    };
    const recipes = createRecipesApi(() => Promise.resolve(Response.json(body)));
    await setup({ recipes, path: '/receitas/r-001' });
    await screen.findByText(t('states.error.body'), {}, { timeout: 4000 });
    expect(screen.queryByText(/Contém/)).toBeNull();
  });

  it('a 401 invalidates me', async () => {
    const recipes = fakeRecipes();
    recipes.list.mockRejectedValue(new RecipesLoadError(401));
    const { queryClient } = await setup({ recipes });
    const spy = vi.spyOn(queryClient, 'invalidateQueries');
    await waitFor(
      () => {
        expect(spy).toHaveBeenCalledWith({ queryKey: meKey });
      },
      { timeout: 4000 },
    );
  });

  it('a cached 404 stays not-found when a refetch fails', async () => {
    const recipes = fakeRecipes();
    const { queryClient } = await setup({ recipes, path: '/receitas/desconhecida' });
    await screen.findByText(t('screens.recipes.notFound.body'));
    recipes.get.mockRejectedValue(new RecipesLoadError(503));
    const calls = recipes.get.mock.calls.length;
    void queryClient.invalidateQueries({ queryKey: ['recipes'] });
    await waitFor(() => {
      expect(recipes.get.mock.calls.length).toBeGreaterThan(calls);
    });
    await waitFor(
      () => {
        expect(queryClient.isFetching()).toBe(0);
      },
      { timeout: 4000 },
    );
    expect(screen.getByText(t('screens.recipes.notFound.body'))).toBeInTheDocument();
    expect(screen.queryByText(t('states.error.body'))).toBeNull();
  });

  it('offline with a cached recipe still renders the detail', async () => {
    const recipes = fakeRecipes();
    const { queryClient } = await setup({ recipes, path: '/receitas/r-001' });
    await screen.findByRole('heading', { level: 1, name: 'Feijoada teste' });
    onlineManager.setOnline(false);
    recipes.get.mockRejectedValue(new RecipesLoadError(0));
    const calls = recipes.get.mock.calls.length;
    void queryClient.invalidateQueries({ queryKey: ['recipes'] });
    await waitFor(() => {
      expect(recipes.get.mock.calls.length).toBeGreaterThan(calls);
    });
    await waitFor(
      () => {
        expect(queryClient.isFetching()).toBe(0);
      },
      { timeout: 4000 },
    );
    expect(screen.getByRole('heading', { level: 1, name: 'Feijoada teste' })).toBeInTheDocument();
    expect(screen.queryByText(t('states.error.body'))).toBeNull();
  });

  it('a cold offline load shows the error state', async () => {
    const recipes = fakeRecipes();
    recipes.list.mockRejectedValue(new RecipesLoadError(0));
    onlineManager.setOnline(false);
    await setup({ recipes });
    await screen.findByText(t('states.error.body'), {}, { timeout: 4000 });
  });

  it('reconnecting refetches a stale list', async () => {
    const recipes = fakeRecipes();
    const { queryClient } = await setup({ recipes });
    await screen.findByRole('list', { name: t('screens.recipes.listLabel') });
    onlineManager.setOnline(false);
    await queryClient.invalidateQueries({ queryKey: ['recipes'], refetchType: 'none' });
    const calls = recipes.list.mock.calls.length;
    onlineManager.setOnline(true);
    await waitFor(() => {
      expect(recipes.list.mock.calls.length).toBeGreaterThan(calls);
    });
  });

  it('offline with cached data still renders the list', async () => {
    const recipes = fakeRecipes();
    const { queryClient } = await setup({ recipes });
    await screen.findByRole('list', { name: t('screens.recipes.listLabel') });
    onlineManager.setOnline(false);
    recipes.list.mockRejectedValue(new RecipesLoadError(0));
    await queryClient.invalidateQueries({ queryKey: ['recipes'] }).catch(() => undefined);
    expect(screen.getByRole('list', { name: t('screens.recipes.listLabel') })).toBeInTheDocument();
  });
});

describe('privacy / session (AC privacy)', () => {
  it('the real session watch drops the recipes cache when the identity changes', async () => {
    const recipes = fakeRecipes();
    const { queryClient, auth } = await setup({ recipes });
    await screen.findByRole('list', { name: t('screens.recipes.listLabel') });
    expect(queryClient.getQueryCache().findAll({ queryKey: ['recipes'] }).length).toBeGreaterThan(
      0,
    );
    const calls = recipes.list.mock.calls.length;
    auth.getMe.mockResolvedValue({ ...FAKE_ME, userId: 'u-b', email: 'b@example.com' });
    await queryClient.invalidateQueries({ queryKey: meKey });
    await waitFor(() => {
      expect(recipes.list.mock.calls.length).toBeGreaterThan(calls);
    });
    expect(queryClient.getQueryData(meKey)).toMatchObject({ userId: 'u-b' });
    await screen.findByRole('list', { name: t('screens.recipes.listLabel') });
  });
});
