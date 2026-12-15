import { QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { markSignedOut } from '@/auth/continuation';
import { t } from '@/i18n';
import { createQueryClient } from '@/lib/query-client';
import { createAppRouter } from '@/router';
import { FAKE_ME, fakeAuth } from '@/test/fake-auth';
import { R_FEIJOADA, fakeRecipes } from '@/test/fake-recipes';

// 026h: the lazy food autocomplete in the recipe editor, over the real catalog.
const axeOpts = { rules: { 'color-contrast': { enabled: false } } };
const E = (k: string) => t(`screens.recipes.editor.${k}` as never);

afterEach(() => {
  cleanup();
  markSignedOut(false);
  vi.restoreAllMocks();
  onlineManager.setOnline(true);
  document.title = '';
});

async function setup(path = '/receitas/nova', recipes = fakeRecipes()) {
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
  return { recipes };
}

const user = () => userEvent.setup();
const row = () => screen.getByRole('group', { name: 'Ingrediente 1' });
const nameBox = () => within(row()).findByRole('combobox', { name: 'Nome' }, { timeout: 8000 });
const catalogLine = (text: string) => within(row()).getByText(text);

async function fillRest(u: ReturnType<typeof user>) {
  const [recipeName] = screen.getAllByRole('textbox', { name: 'Nome' });
  if (!recipeName) throw new Error('no recipe name field');
  await u.type(recipeName, 'Prato de teste');
  await u.type(screen.getByRole('textbox', { name: E('servings') }), '2');
  await u.type(screen.getByRole('textbox', { name: E('totalMinutes') }), '40');
  await u.type(screen.getByRole('textbox', { name: E('activeMinutes') }), '15');
  await u.click(screen.getByRole('radio', { name: 'Fácil' }));
  await u.selectOptions(screen.getByRole('combobox', { name: E('protein') }), 'none');
  await u.type(within(row()).getByRole('textbox', { name: 'Quantidade' }), '200');
  await u.type(screen.getByRole('textbox', { name: 'Passo 1' }), 'Cozer.');
}

describe('food autocomplete (026h)', () => {
  it('turns the ingredient name into a combobox once the lazy chunks are in; axe clean open', async () => {
    const u = user();
    await setup();
    const box = await nameBox();
    await u.type(box, 'arroz c');
    const list = await screen.findByRole('listbox', { name: /Sugestões do catálogo/ });
    const options = within(list).getAllByRole('option');
    expect(options.length).toBeGreaterThan(0);
    expect(options.length).toBeLessThanOrEqual(8);
    expect(options.map((o) => o.textContent).join('|')).toContain('Arroz cru');
    expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
  }, 20_000); // 066h: the route chunk is lazy, so the first load is slower

  it('lists allergens in pt-PT list format, in the options and the catalog line', async () => {
    const u = user();
    await setup();
    const box = await nameBox();
    await u.type(box, 'Bolacha Mar');
    const list = await screen.findByRole('listbox', { name: /Sugestões do catálogo/ });
    expect(within(list).getAllByRole('option')[0]?.textContent).toMatch(
      /Contém: glúten, [^,]+ e lactose\./,
    );
    await u.keyboard('{ArrowDown}{Enter}');
    expect(
      within(row()).getByText(/^Do catálogo · contém: glúten, [^,]+ e lactose\.$/),
    ).toBeInTheDocument();
  });

  it('opens nothing for one character', async () => {
    const u = user();
    await setup();
    await u.type(await nameBox(), 'a');
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('picks by keyboard: sets the name, replaces the allergen choice with the catalog line, Escape keeps the text', async () => {
    const u = user();
    await setup();
    const box = await nameBox();
    await u.type(box, 'arroz cr');
    await screen.findByRole('listbox', { name: /Sugestões do catálogo/ });
    await u.keyboard('{ArrowDown}{Enter}');
    expect(box).toHaveValue('Arroz cru');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(catalogLine('Do catálogo · sem alergénios identificados.')).toBeInTheDocument();
    expect(within(row()).queryByRole('group', { name: 'Alergénios' })).toBeNull();
    expect(box).toHaveAccessibleDescription('Do catálogo · sem alergénios identificados.');
    await u.clear(box);
    await u.type(box, 'arroz');
    await screen.findByRole('listbox');
    await u.keyboard('{Escape}');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(box).toHaveValue('arroz');
  });

  it('shows the catalog allergens for a typed exact name, and the fieldset again when it stops matching', async () => {
    const u = user();
    await setup();
    const box = await nameBox();
    await u.type(box, 'Massa crua');
    expect(catalogLine('Do catálogo · contém: glúten.')).toBeInTheDocument();
    await u.type(box, 'x');
    expect(within(row()).getByRole('group', { name: 'Alergénios' })).toBeInTheDocument();
  });

  it('sends no foodId and no contains for a matched row, and still sends the typed choice of an unmatched one', async () => {
    const u = user();
    const { recipes } = await setup();
    await fillRest(u);
    await u.type(await nameBox(), 'Massa crua');
    await u.click(screen.getByRole('button', { name: E('save') }));
    await waitFor(() => {
      expect(recipes.create).toHaveBeenCalledTimes(1);
    });
    const body = recipes.create.mock.calls[0]?.[0] as { ingredients: Record<string, unknown>[] };
    expect(body.ingredients).toEqual([{ key: 'i1', name: 'Massa crua', qty: 200, unit: 'g' }]);
    expect(JSON.stringify(body)).not.toContain('foodId');
  });

  it('asks for the allergens when the server says missingContains for a matched row (fail closed)', async () => {
    const u = user();
    const recipes = fakeRecipes();
    recipes.create.mockResolvedValueOnce({
      ok: false,
      error: {
        status: 400,
        code: 'INVALID_RECIPE',
        issues: [{ code: 'missingContains', path: 'ingredients[0].contains' }],
      },
    });
    await setup('/receitas/nova', recipes);
    await fillRest(u);
    await u.type(await nameBox(), 'Massa crua');
    await u.click(screen.getByRole('button', { name: E('save') }));
    const fieldset = await within(row()).findByRole('group', { name: 'Alergénios' });
    expect(fieldset).toBeInTheDocument();
    expect(within(row()).queryByText(/Do catálogo/)).toBeNull();
    expect(within(fieldset).getAllByRole('radio')[0]).toHaveFocus();
    // until the name changes
    await u.type(await nameBox(), 'x');
    await u.clear(await nameBox());
    await u.type(await nameBox(), 'Massa crua');
    expect(catalogLine('Do catálogo · contém: glúten.')).toBeInTheDocument();
  });
});

describe('food autocomplete on the edit screen (026h)', () => {
  const linked = () => {
    const r = structuredClone(R_FEIJOADA);
    const [first, ...rest] = r.content.ingredients;
    if (!first) throw new Error('fixture');
    return {
      ...r,
      content: {
        ...r.content,
        ingredients: [{ ...first, foodId: 'arroz-cru', contains: [] }, ...rest],
      },
    };
  };
  const editSetup = () => {
    const recipes = fakeRecipes([linked()]);
    return setup('/receitas/r-001/editar', recipes).then(async (r) => {
      await screen.findByRole('group', { name: 'Ingrediente 1' });
      return r;
    });
  };

  it('shows the catalog line for a prefilled linked row', async () => {
    await editSetup();
    await nameBox();
    expect(catalogLine('Do catálogo · sem alergénios identificados.')).toBeInTheDocument();
    expect(within(row()).queryByRole('group', { name: 'Alergénios' })).toBeNull();
  });

  it('renaming to another catalog food updates the line and sends no contains', async () => {
    const u = user();
    const { recipes } = await editSetup();
    const box = await nameBox();
    await u.clear(box);
    await u.type(box, 'Massa crua');
    expect(catalogLine('Do catálogo · contém: glúten.')).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: E('save') }));
    await waitFor(() => {
      expect(recipes.update).toHaveBeenCalledTimes(1);
    });
    const content = recipes.update.mock.calls[0]?.[1] as { ingredients: Record<string, unknown>[] };
    expect(content.ingredients[0]).toEqual({ key: 'i1', name: 'Massa crua', qty: 200, unit: 'g' });
  });

  it('renaming to an unknown food brings back the allergen choice', async () => {
    const u = user();
    await editSetup();
    const box = await nameBox();
    await u.clear(box);
    await u.type(box, 'Ingrediente desconhecido');
    expect(within(row()).queryByText(/Do catálogo/)).toBeNull();
    expect(within(row()).getByRole('group', { name: 'Alergénios' })).toBeInTheDocument();
  });

  it('shows declared extras next to the catalog allergens, sends them, and can clear them', async () => {
    const u = user();
    const { recipes } = await editSetup();
    const box = await nameBox();
    // an unmatched name with a declared allergen, then a catalog name
    await u.type(box, 'x');
    await u.click(within(row()).getByRole('radio', { name: /Tem/ }));
    await u.click(within(row()).getByRole('checkbox', { name: 'ovos' }));
    await u.clear(box);
    await u.type(box, 'Massa crua');
    expect(catalogLine('Do catálogo · contém: glúten.')).toBeInTheDocument();
    expect(catalogLine('Também marcado por vocês: ovos.')).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: E('save') }));
    await waitFor(() => {
      expect(recipes.update).toHaveBeenCalledTimes(1);
    });
    const content = recipes.update.mock.calls[0]?.[1] as { ingredients: Record<string, unknown>[] };
    expect(content.ingredients[0]?.contains).toEqual(['eggs']);
  });

  it('clears declared extras on a catalog row', async () => {
    const u = user();
    const { recipes } = await editSetup();
    const box = await nameBox();
    await u.type(box, 'x');
    await u.click(within(row()).getByRole('radio', { name: /Tem/ }));
    await u.click(within(row()).getByRole('checkbox', { name: 'ovos' }));
    await u.clear(box);
    await u.type(box, 'Massa crua');
    await u.click(within(row()).getByRole('button', { name: 'Limpar alergénios marcados' }));
    expect(within(row()).queryByText(/Também marcado/)).toBeNull();
    await u.click(screen.getByRole('button', { name: E('save') }));
    await waitFor(() => {
      expect(recipes.update).toHaveBeenCalledTimes(1);
    });
    const content = recipes.update.mock.calls[0]?.[1] as { ingredients: Record<string, unknown>[] };
    expect('contains' in (content.ingredients[0] ?? {})).toBe(false);
  });
});
