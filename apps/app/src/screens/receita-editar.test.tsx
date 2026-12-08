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

// 026h: these suites cover the plain 026c/026e rows; the catalog autocomplete has its own suite.
vi.mock('@/recipes/use-food-index', () => ({ useFoodIndex: () => undefined }));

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
  return { router, history, queryClient, recipes, details };
}

const user = () => userEvent.setup();
const head = <T,>(list: T[]): T => {
  const v = list[0];
  if (v === undefined) throw new Error('empty');
  return v;
};
const nome = () => head(screen.getAllByRole('textbox', { name: 'Nome' }));
const save = () => screen.getByRole('button', { name: E('save') });
const submitBtn = () => screen.getByRole('button', { name: /^(Guardar receita|A guardar…)$/ });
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

function deferred<T>() {
  let resolve: (v: T) => void = () => undefined;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe('save flow (AC8, AC10)', () => {
  it('pending state, one send for a double submit, awaited invalidation, replace and h1 focus', async () => {
    const u = user();
    const { recipes, queryClient, router, history } = await setup();
    await screen.findAllByRole('textbox', { name: 'Nome' });
    const gate = deferred<undefined>();
    const real = queryClient.invalidateQueries.bind(queryClient);
    const spy = vi
      .spyOn(queryClient, 'invalidateQueries')
      .mockImplementation((filters, options) => {
        const key = (filters as { queryKey?: readonly unknown[] } | undefined)?.queryKey;
        if (key?.[0] === 'recipes') return gate.promise.then(() => real(filters, options));
        return real(filters, options);
      });
    const update = deferred<{ ok: true; rev: number }>();
    recipes.update.mockImplementationOnce(() => update.promise);
    await u.click(save());
    await waitFor(() => {
      expect(submitBtn()).toHaveTextContent(t('screens.recipes.editor.saving'));
    });
    expect(submitBtn()).toHaveAttribute('aria-disabled', 'true');
    await u.click(submitBtn());
    expect(recipes.update).toHaveBeenCalledTimes(1);
    update.resolve({ ok: true, rev: 2 });
    await waitFor(() => {
      expect(spy).toHaveBeenCalledWith({ queryKey: ['recipes'] });
    });
    // invalidation not finished yet: still on the edit screen, still pending
    expect(router.state.location.pathname).toBe('/receitas/r-001/editar');
    expect(submitBtn()).toHaveTextContent(t('screens.recipes.editor.saving'));
    gate.resolve(undefined);
    expect(await screen.findByText(t('screens.recipes.editor.saved'))).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/receitas/r-001');
    expect((router.state.location.state as { recipeSaved?: unknown }).recipeSaved).toBe(true);
    expect(history.length).toBe(2); // replaced, not pushed
    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 1 })).toHaveFocus();
    });
  });

  it.each([
    ['archived', { status: 409, code: 'RECIPE_ARCHIVED' }],
    ['404', { status: 404 }],
  ])('%s on save invalidates the recipes', async (_n, error) => {
    const u = user();
    const { recipes, queryClient } = await setup();
    await screen.findAllByRole('textbox', { name: 'Nome' });
    const spy = vi.spyOn(queryClient, 'invalidateQueries');
    recipes.update.mockResolvedValueOnce({ ok: false, error });
    await u.click(save());
    await screen.findByText(E('errors.archived'));
    expect(spy).toHaveBeenCalledWith({ queryKey: ['recipes'] });
  });

  it('sends exactly the content and the revision, nothing else', async () => {
    const u = user();
    const { recipes } = await setup();
    await screen.findAllByRole('textbox', { name: 'Nome' });
    await u.click(save());
    await waitFor(() => {
      expect(recipes.update).toHaveBeenCalledTimes(1);
    });
    const call = recipes.update.mock.calls[0];
    expect(call).toHaveLength(3);
    const [id, content, rev] = call ?? [];
    expect({ id, rev }).toEqual({ id: 'r-001', rev: 1 });
    expect(content).not.toHaveProperty('rev');
    expect(content).not.toHaveProperty('personId');
  });
});

describe('reload in flight (AC9)', () => {
  const stale = { ok: false as const, error: { status: 409, code: 'RECIPE_STALE' } };

  it('reads "A recarregar…", is aria-disabled and ignores submit meanwhile', async () => {
    const u = user();
    const { recipes } = await setup();
    await screen.findAllByRole('textbox', { name: 'Nome' });
    recipes.update.mockResolvedValueOnce(stale);
    await u.click(save());
    await screen.findByText(E('errors.stale'));
    const gate = deferred<RecipeDetail | null>();
    recipes.get.mockImplementationOnce(() => gate.promise);
    await u.click(screen.getByRole('button', { name: E('reload') }));
    const btn = await screen.findByRole('button', { name: E('reloading') });
    expect(btn).toHaveAttribute('aria-disabled', 'true');
    await u.click(save());
    expect(recipes.update).toHaveBeenCalledTimes(1);
    gate.resolve({ ...recipe(), rev: 2 });
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: E('reloading') })).toBeNull();
    });
  });

  it('a reload that finds nothing shows the not-found state', async () => {
    const u = user();
    const { recipes } = await setup();
    await screen.findAllByRole('textbox', { name: 'Nome' });
    recipes.update.mockResolvedValueOnce(stale);
    await u.click(save());
    await screen.findByText(E('errors.stale'));
    recipes.get.mockResolvedValueOnce(null);
    await u.click(screen.getByRole('button', { name: E('reload') }));
    await screen.findByRole('heading', { level: 1, name: 'Receita não encontrada' });
    expect(screen.queryByRole('textbox')).toBeNull();
  });
});

describe('prefill and linked rows, more (AC4, AC6)', () => {
  it('prefills "Tem alergénios" with its chips and q.b. in the screen', async () => {
    const base = recipe();
    const second = base.content.ingredients[1];
    if (!second) throw new Error('fixture');
    base.content = {
      ...base.content,
      ingredients: base.content.ingredients.map((i) =>
        i.key === second.key ? { ...second, contains: ['soy'] } : i,
      ),
    };
    await setup({ details: [base] });
    await screen.findAllByRole('textbox', { name: 'Nome' });
    const row = ingredient(2);
    expect(within(row).getByRole('radio', { name: 'Tem alergénios' })).toBeChecked();
    expect(within(row).getByRole('checkbox', { name: 'soja' })).toBeChecked();
    expect(within(ingredient(4)).getByRole('combobox', { name: 'Unidade' })).toHaveDisplayValue(
      'q.b.',
    );
  });

  it('a unit change keeps the link and the foodId', async () => {
    const u = user();
    const { recipes } = await setup();
    await screen.findAllByRole('textbox', { name: 'Nome' });
    const row = ingredient(1);
    await u.selectOptions(within(row).getByRole('combobox', { name: 'Unidade' }), 'ml');
    expect(within(row).getByText(E('ingredients.linked'))).toBeInTheDocument();
    await u.click(save());
    await waitFor(() => {
      expect(recipes.update).toHaveBeenCalled();
    });
    const content = recipes.update.mock.calls[0]?.[1] as { ingredients: Record<string, unknown>[] };
    expect(content.ingredients[0]).toMatchObject({ foodId: 'arroz-cru', unit: 'ml' });
  });

  it('a unit change clears the weight error, so switching back to "un." does not bring it back', async () => {
    const u = user();
    await setup();
    await screen.findAllByRole('textbox', { name: 'Nome' });
    const row = ingredient(1);
    const unit = () => within(row).getByRole('combobox', { name: 'Unidade' });
    await u.selectOptions(unit(), 'unit');
    await u.type(within(row).getByRole('textbox', { name: E('ingredients.gramsEach') }), '5000');
    await u.click(save());
    expect(
      await within(row).findByText(
        t('screens.recipes.editor.issues.gramsEachRange', { min: 1, max: 2000 }),
      ),
    ).toBeInTheDocument();
    await u.selectOptions(unit(), 'g');
    await u.selectOptions(unit(), 'unit');
    expect(
      within(row).queryByText(
        t('screens.recipes.editor.issues.gramsEachRange', { min: 1, max: 2000 }),
      ),
    ).toBeNull();
  });

  it('a removed row key is never reused by a row added afterwards', async () => {
    const u = user();
    const { recipes } = await setup();
    await screen.findAllByRole('textbox', { name: 'Nome' });
    await u.click(within(ingredient(4)).getByRole('button', { name: E('ingredients.remove') }));
    await u.click(screen.getByRole('button', { name: E('ingredients.add') }));
    const row = ingredient(4);
    await u.type(within(row).getByRole('textbox', { name: 'Nome' }), 'Pimenta');
    await u.type(within(row).getByRole('textbox', { name: 'Quantidade' }), '5');
    await u.click(within(row).getByRole('radio', { name: 'Não tem alergénios' }));
    await u.click(save());
    await waitFor(() => {
      expect(recipes.update).toHaveBeenCalled();
    });
    const content = recipes.update.mock.calls[0]?.[1] as { ingredients: { key: string }[] };
    const keys = content.ingredients.map((i) => i.key);
    expect(keys.slice(0, 3)).toEqual(['i1', 'i2', 'i3']);
    expect(keys).toHaveLength(4);
    expect(keys[3]).not.toBe('i4');
  });
});
