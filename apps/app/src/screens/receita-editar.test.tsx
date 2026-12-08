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
import type { RecipeDetail } from '@/recipes/api';
import { createAppRouter } from '@/router';
import { FAKE_ME, fakeAuth } from '@/test/fake-auth';
import { R_FEIJOADA, fakeRecipes } from '@/test/fake-recipes';

const axeOpts = { rules: { 'color-contrast': { enabled: false } } };
const E = (k: string) => t(`screens.recipes.editor.${k}` as never);

const recipe = (over: Partial<RecipeDetail> = {}): RecipeDetail => {
  const r = structuredClone(R_FEIJOADA);
  const [first, second, third, ...rest] = r.content.ingredients;
  if (!first || !second || !third) throw new Error('fixture');
  return {
    ...r,
    content: {
      ...r.content,
      ingredients: [
        { ...first, foodId: 'arroz-cru', contains: [] },
        second,
        { ...third, gramsEach: 120 },
        ...rest,
      ],
    },
    ...over,
  };
};

afterEach(() => {
  cleanup();
  markSignedOut(false);
  vi.restoreAllMocks();
  onlineManager.setOnline(true);
  document.title = '';
});

async function setup({
  details = [recipe()],
  path = '/receitas/r-001/editar',
}: { details?: RecipeDetail[]; path?: string } = {}) {
  const recipes = fakeRecipes(details);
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
  return { router, queryClient, recipes, details };
}

const user = () => userEvent.setup();
const head = <T,>(list: T[]): T => {
  const v = list[0];
  if (v === undefined) throw new Error('empty');
  return v;
};
const nome = () => head(screen.getAllByRole('textbox', { name: 'Nome' }));
const save = () => screen.getByRole('button', { name: E('save') });
const ingredient = (n: number) => screen.getByRole('group', { name: `Ingrediente ${String(n)}` });

describe('entry (AC1)', () => {
  it('shows a neutral link first on the detail, and none for an archived recipe', async () => {
    await setup({ path: '/receitas/r-001' });
    const link = await screen.findByRole('link', { name: 'Editar receita' });
    expect(link).toHaveAttribute('href', '/receitas/r-001/editar');
    cleanup();
    await setup({ details: [recipe({ archived: true })], path: '/receitas/r-001' });
    await screen.findByText(t('screens.recipes.archived'));
    expect(screen.queryByRole('link', { name: 'Editar receita' })).toBeNull();
  });
});

describe('screen and states (AC2, AC3, AC4)', () => {
  it('prefills the form', async () => {
    await setup();
    await screen.findAllByRole('textbox', { name: 'Nome' });
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Editar receita');
    expect(document.title).toBe('Editar receita · Prato');
    expect(screen.getByRole('link', { name: 'Receita' })).toHaveAttribute(
      'href',
      '/receitas/r-001',
    );
    expect(nome()).toHaveValue('Feijoada teste');
    expect(screen.getByRole('textbox', { name: E('servings') })).toHaveValue('2');
    expect(screen.getByRole('radio', { name: 'Média' })).toBeChecked();
    expect(within(ingredient(3)).getByRole('textbox', { name: 'Quantidade' })).toHaveValue('1,5');
    expect(within(ingredient(4)).queryByRole('textbox', { name: 'Quantidade' })).toBeNull();
    expect(screen.getAllByRole('button', { name: E('save') })).toHaveLength(1);
    expect(screen.getByRole('textbox', { name: 'Passo 1' })).toHaveValue(
      'Cozer o feijão.\nJuntar tudo.',
    );
  });

  it('not found, archived and no form', async () => {
    await setup({ path: '/receitas/nada/editar' });
    await screen.findByRole('heading', { level: 1, name: 'Receita não encontrada' });
    expect(screen.queryByRole('textbox')).toBeNull();
    cleanup();
    await setup({ details: [recipe({ archived: true })] });
    await screen.findByText(t('screens.recipes.archived'));
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Editar receita');
    expect(screen.getByText(t('screens.recipes.archived'))).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Ver receitas da casa' })).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('load error offers a retry; 401 invalidates me', async () => {
    const recipes = fakeRecipes([recipe()]);
    const { RecipesLoadError } = await import('@/recipes/api');
    recipes.get.mockRejectedValue(new RecipesLoadError(401));
    const queryClient = createQueryClient();
    const spy = vi.spyOn(queryClient, 'invalidateQueries');
    const history = createMemoryHistory({ initialEntries: ['/hoje', '/receitas/r-001/editar'] });
    const router = createAppRouter({ history, queryClient, auth: fakeAuth(FAKE_ME), recipes });
    await router.load();
    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    await screen.findByRole('button', { name: t('states.error.retry') }, { timeout: 4000 });
    await waitFor(() => {
      expect(spy).toHaveBeenCalledWith({ queryKey: meKey });
    });
  });
});

describe('carry-through and linked rows (AC5-AC7)', () => {
  it('saves { content, rev } with carried fields intact, then shows the detail', async () => {
    const u = user();
    const { recipes, details } = await setup();
    const servings = await screen.findByRole('textbox', { name: E('servings') });
    await u.clear(servings);
    await u.type(servings, '3');
    await u.click(save());
    await waitFor(() => {
      expect(recipes.update).toHaveBeenCalledTimes(1);
    });
    const [id, content, rev] = recipes.update.mock.calls[0] as [
      string,
      Record<string, unknown>,
      number,
    ];
    expect(id).toBe('r-001');
    expect(rev).toBe(1);
    const base = R_FEIJOADA.content;
    expect(content).toMatchObject({
      servings: 3,
      equipment: base.equipment,
      tags: base.tags,
      bimby: base.bimby,
      notes: base.notes,
      source: base.source,
    });
    const rows = content.ingredients as Record<string, unknown>[];
    expect(rows[0]).toMatchObject({ key: 'i1', foodId: 'arroz-cru', contains: [] });
    expect(rows[2]).toMatchObject({ key: 'i3', gramsEach: 120 });
    expect(Object.keys(recipes.update.mock.calls[0] ?? [])).toHaveLength(3);
    expect(await screen.findByText(t('screens.recipes.editor.saved'))).toBeInTheDocument();
    expect(details[0]?.rev).toBe(2);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Feijoada teste');
  });

  it('a linked row shows the hint; renaming it reveals the allergens and drops the link', async () => {
    const u = user();
    const { recipes } = await setup();
    await screen.findAllByRole('textbox', { name: 'Nome' });
    const row = ingredient(1);
    expect(within(row).getByText(E('ingredients.linked'))).toBeInTheDocument();
    expect(within(row).queryByRole('radio')).toBeNull();
    // a unit change keeps the link
    await u.type(within(row).getByRole('textbox', { name: 'Nome' }), 'x');
    expect(within(row).queryByText(E('ingredients.linked'))).toBeNull();
    expect(within(row).getByRole('radio', { name: 'Não tem alergénios' })).toBeChecked();
    await u.click(save());
    await waitFor(() => {
      expect(recipes.update).toHaveBeenCalled();
    });
    const content = recipes.update.mock.calls[0]?.[1] as { ingredients: Record<string, unknown>[] };
    expect(content.ingredients[0]).not.toHaveProperty('foodId');
  });

  it('missingContains on a renamed row lands on its radios', async () => {
    const u = user();
    const { recipes } = await setup();
    await screen.findAllByRole('textbox', { name: 'Nome' });
    const name = within(ingredient(1)).getByRole('textbox', { name: 'Nome' });
    await u.type(name, 'x');
    recipes.update.mockResolvedValueOnce({
      ok: false,
      error: {
        status: 400,
        code: 'INVALID_RECIPE',
        issues: [{ code: 'missingContains', path: 'ingredients[0].contains' }],
      },
    });
    await u.click(save());
    expect(await screen.findByText(E('issues.missingContains'))).toBeInTheDocument();
    expect(within(ingredient(1)).getByRole('radio', { name: 'Não tem alergénios' })).toHaveFocus();
  });
});

describe('outcomes (AC9-AC11)', () => {
  const stale = { ok: false as const, error: { status: 409, code: 'RECIPE_STALE' } };

  it('stale keeps values, reload rebuilds from the newer version and announces', async () => {
    const u = user();
    const { details, recipes, queryClient } = await setup();
    const name = head(await screen.findAllByRole('textbox', { name: 'Nome' }));
    await u.clear(name);
    await u.type(name, 'Meu nome');
    const first = details[0];
    if (!first) throw new Error('x');
    first.rev = 2;
    (first.content as { name: string }).name = 'Nome do outro';
    // a background refetch never rebuilds the form
    await queryClient.refetchQueries({ queryKey: ['recipes'] });
    expect(nome()).toHaveValue('Meu nome');
    await u.click(save());
    const alert = await screen.findByText(E('errors.stale'));
    expect(alert).toBeInTheDocument();
    expect(recipes.update.mock.calls[0]?.[2]).toBe(1);
    expect(nome()).toHaveValue('Meu nome');
    expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
    await u.click(screen.getByRole('button', { name: E('reload') }));
    await waitFor(() => {
      expect(nome()).toHaveValue('Nome do outro');
    });
    expect(nome()).toHaveFocus();
    expect(screen.queryByText(E('errors.stale'))).toBeNull();
    expect(screen.getByText(E('reloaded'))).toBeInTheDocument();
    await u.click(save());
    await waitFor(() => {
      expect(recipes.update.mock.calls[1]?.[2]).toBe(2);
    });
  });

  it('a failed reload keeps the form and says so; a reload to archived shows the state', async () => {
    const u = user();
    const { details, recipes } = await setup();
    await screen.findAllByRole('textbox', { name: 'Nome' });
    recipes.update.mockResolvedValue(stale);
    await u.click(save());
    await screen.findByText(E('errors.stale'));
    recipes.get.mockRejectedValueOnce(new Error('down'));
    await u.click(screen.getByRole('button', { name: E('reload') }));
    expect(await screen.findByText(E('errors.reloadFailed'))).toBeInTheDocument();
    expect(nome()).toBeInTheDocument();
    const first = details[0];
    if (!first) throw new Error('x');
    first.archived = true;
    await u.click(screen.getByRole('button', { name: E('reload') }));
    expect(await screen.findByText(t('screens.recipes.archived'))).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it.each([
    ['archived', { status: 409, code: 'RECIPE_ARCHIVED' }],
    ['404', { status: 404 }],
  ])('%s on save shows the removed notice and keeps values', async (_n, error) => {
    const u = user();
    const { recipes } = await setup();
    await screen.findAllByRole('textbox', { name: 'Nome' });
    recipes.update.mockResolvedValueOnce({ ok: false, error });
    await u.click(save());
    expect(await screen.findByText(E('errors.archived'))).toBeInTheDocument();
    expect(nome()).toHaveValue('Feijoada teste');
  });

  it('unknownFoodId lands on the row name; an unrendered field goes to the form notice', async () => {
    const u = user();
    const { recipes } = await setup();
    await screen.findAllByRole('textbox', { name: 'Nome' });
    recipes.update.mockResolvedValueOnce({
      ok: false,
      error: {
        status: 400,
        code: 'INVALID_RECIPE',
        issues: [{ code: 'unknownFoodId', path: 'ingredients[0].foodId' }],
      },
    });
    await u.click(save());
    expect(await screen.findByText(E('issues.unknownFood'))).toBeInTheDocument();
    recipes.update.mockResolvedValueOnce({
      ok: false,
      error: {
        status: 400,
        code: 'INVALID_RECIPE',
        issues: [{ code: 'badShape', path: 'bimby.steps[0]' }],
      },
    });
    await u.click(save());
    expect(await screen.findByText(E('errors.failed'))).toBeInTheDocument();
  });

  it('offline: nothing is sent', async () => {
    const u = user();
    const { recipes } = await setup();
    await screen.findAllByRole('textbox', { name: 'Nome' });
    onlineManager.setOnline(false);
    window.dispatchEvent(new Event('offline'));
    await screen.findByText(E('offline'));
    await u.click(save());
    expect(recipes.update).not.toHaveBeenCalled();
    expect(save()).toHaveAttribute('aria-disabled', 'true');
  });
});
