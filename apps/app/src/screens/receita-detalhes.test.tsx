import { EQUIPMENT, RECIPE_TAGS } from '@prato/domain';
import { QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { markSignedOut } from '@/auth/continuation';
import { t } from '@/i18n';
import { createQueryClient } from '@/lib/query-client';
import type { RecipeDetail, RecipeSaveError } from '@/recipes/api';
import { labelEquipment, labelTag } from '@/recipes/format';
import { createAppRouter } from '@/router';
import { FAKE_ME, fakeAuth } from '@/test/fake-auth';
import { R_FEIJOADA, fakeRecipes } from '@/test/fake-recipes';

// 026h: these suites cover the plain 026c/026e rows; the catalog autocomplete has its own suite.
vi.mock('@/recipes/use-food-index', () => ({ useFoodIndex: () => undefined }));

const axeOpts = { rules: { 'color-contrast': { enabled: false } } };
const E = (k: string, vars?: Record<string, string | number>) =>
  t(`screens.recipes.editor.${k}` as never, vars);

afterEach(() => {
  cleanup();
  markSignedOut(false);
  vi.restoreAllMocks();
  onlineManager.setOnline(true);
  document.title = '';
});

async function setup({
  details,
  path = '/receitas/nova',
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
  await screen.findAllByRole('textbox', { name: 'Nome' });
  return { recipes };
}

const user = () => userEvent.setup();
type U = ReturnType<typeof user>;
const first = <T,>(list: T[]): T => {
  const v = list[0];
  if (v === undefined) throw new Error('empty');
  return v;
};
const nome = () => first(screen.getAllByRole('textbox', { name: 'Nome' }));
const save = () => screen.getByRole('button', { name: E('save') });
const ingredient = (n: number) => screen.getByRole('group', { name: `Ingrediente ${String(n)}` });

async function fillMinimal(u: U) {
  await u.type(nome(), 'Prato de teste');
  await u.type(screen.getByRole('textbox', { name: E('servings') }), '2');
  await u.type(screen.getByRole('textbox', { name: E('totalMinutes') }), '40');
  await u.type(screen.getByRole('textbox', { name: E('activeMinutes') }), '15');
  await u.click(screen.getByRole('radio', { name: 'Fácil' }));
  await u.selectOptions(screen.getByRole('combobox', { name: E('protein') }), 'none');
  const ing = ingredient(1);
  await u.type(within(ing).getByRole('textbox', { name: 'Nome' }), 'Arroz');
  await u.type(within(ing).getByRole('textbox', { name: 'Quantidade' }), '200');
  await u.click(within(ing).getByRole('radio', { name: 'Não tem alergénios' }));
  await u.type(screen.getByRole('textbox', { name: 'Passo 1' }), 'Primeiro.');
}

const sentContent = (recipes: Awaited<ReturnType<typeof setup>>['recipes']) =>
  recipes.create.mock.calls[0]?.[0] as Record<string, unknown>;

describe('026f AC1: order', () => {
  it('shows the fields in the specified DOM order', async () => {
    await setup();
    const order = [
      'Nome',
      E('servings'),
      E('meals'),
      E('totalMinutes'),
      E('activeMinutes'),
      E('effort'),
      E('protein'),
      E('equipment'),
      E('tags'),
      E('ingredients.title'),
      t('screens.recipes.steps.title'),
      E('notes'),
      E('source.title'),
      E('save'),
    ];
    const el = (label: string) => {
      for (const role of ['group', 'heading', 'combobox', 'textbox', 'button'] as const) {
        const hit = screen.queryAllByRole(role, { name: label })[0];
        if (hit) return hit;
      }
      return null;
    };
    const nodes = order.map((l) => {
      const n = el(l);
      if (!n) throw new Error(`missing ${l}`);
      return n;
    });
    for (let i = 1; i < nodes.length; i += 1) {
      const a = nodes[i - 1];
      const b = nodes[i];
      if (!a || !b) throw new Error('node');
      expect(
        a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING,
        order[i],
      ).toBeTruthy();
    }
  });
});

describe('026f AC2: meals with personal slots', () => {
  it('lists four checkboxes in time order and saves breakfast only with no meals', async () => {
    const u = user();
    const { recipes } = await setup();
    const group = screen.getByRole('group', { name: E('meals') });
    expect(group).toHaveAccessibleDescription(E('mealsHint'));
    expect(
      within(group)
        .getAllByRole('checkbox')
        .map((c) => c.closest('label')?.textContent),
    ).toEqual(['Pequeno-almoço', 'Almoço', 'Lanche', 'Jantar']);
    expect(within(group).getByRole('checkbox', { name: 'Pequeno-almoço' })).not.toBeChecked();
    expect(within(group).getByRole('checkbox', { name: 'Lanche' })).not.toBeChecked();
    await fillMinimal(u);
    await u.click(within(group).getByRole('checkbox', { name: 'Almoço' }));
    await u.click(within(group).getByRole('checkbox', { name: 'Jantar' }));
    await u.click(within(group).getByRole('checkbox', { name: 'Pequeno-almoço' }));
    await u.click(save());
    await waitFor(() => {
      expect(recipes.create).toHaveBeenCalledTimes(1);
    });
    const c = sentContent(recipes);
    expect(c.meals).toEqual([]);
    expect(c.tags).toEqual(['breakfast']);
  });

  it('none checked: noMeal on the fieldset, first checkbox focused', async () => {
    const u = user();
    const { recipes } = await setup();
    await fillMinimal(u);
    const group = screen.getByRole('group', { name: E('meals') });
    await u.click(within(group).getByRole('checkbox', { name: 'Almoço' }));
    await u.click(within(group).getByRole('checkbox', { name: 'Jantar' }));
    await u.click(save());
    expect(recipes.create).not.toHaveBeenCalled();
    expect(group).toHaveAccessibleDescription(`Escolhe pelo menos uma refeição. ${E('mealsHint')}`);
    expect(within(group).getByRole('checkbox', { name: 'Pequeno-almoço' })).toHaveFocus();
  });
});

describe('026f AC3, AC4: equipment and tags', () => {
  it('renders every value as a chip, nothing preselected, and sends vocabulary order', async () => {
    const u = user();
    const { recipes } = await setup();
    const eq = screen.getByRole('group', { name: E('equipment') });
    expect(eq).toHaveAccessibleDescription(E('equipmentHint'));
    expect(
      within(eq)
        .getAllByRole('checkbox')
        .map((c) => c.closest('label')?.textContent),
    ).toEqual(EQUIPMENT.map(labelEquipment));
    const tags = screen.getByRole('group', { name: E('tags') });
    expect(tags).toHaveAccessibleDescription(E('tagsHint'));
    expect(
      within(tags)
        .getAllByRole('checkbox')
        .map((c) => c.closest('label')?.textContent),
    ).toEqual(RECIPE_TAGS.filter((x) => x !== 'breakfast' && x !== 'snack').map(labelTag));
    for (const box of screen.getAllByRole('checkbox')) {
      if (eq.contains(box) || tags.contains(box)) expect(box).not.toBeChecked();
    }
    await fillMinimal(u);
    await u.click(within(eq).getByRole('checkbox', { name: 'Forno' }));
    await u.click(within(eq).getByRole('checkbox', { name: 'Air fryer' }));
    await u.click(within(tags).getByRole('checkbox', { name: 'Sopa' }));
    await u.click(within(tags).getByRole('checkbox', { name: 'Dá para a marmita' }));
    await u.click(save());
    await waitFor(() => {
      expect(recipes.create).toHaveBeenCalledTimes(1);
    });
    const c = sentContent(recipes);
    expect(c.equipment).toEqual(['oven', 'airFryer']);
    expect(c.tags).toEqual(['packable', 'soup']);
  });
});

describe('026f AC5, AC6: weight per unit', () => {
  it('shows the field only for "un.", keeps the value, and checks the bounds', async () => {
    const u = user();
    const { recipes } = await setup();
    await fillMinimal(u);
    const ing = ingredient(1);
    const weight = () => within(ing).queryByRole('textbox', { name: E('ingredients.gramsEach') });
    expect(weight()).toBeNull();
    await u.selectOptions(within(ing).getByRole('combobox', { name: 'Unidade' }), 'unit');
    await u.clear(within(ing).getByRole('textbox', { name: 'Quantidade' }));
    await u.type(within(ing).getByRole('textbox', { name: 'Quantidade' }), '2');
    const w = weight();
    if (!w) throw new Error('no weight field');
    expect(w).toHaveAttribute('inputmode', 'decimal');
    expect(w).toHaveAttribute('autocomplete', 'off');
    expect(w).toHaveAccessibleDescription(E('ingredients.gramsEachHint'));
    await u.type(w, '3000');
    await u.click(save());
    expect(recipes.create).not.toHaveBeenCalled();
    expect(weight()).toHaveAccessibleDescription(
      `Usa um peso entre 1 e 2000 g. ${E('ingredients.gramsEachHint')}`,
    );
    expect(weight()).toHaveFocus();
    const unit = () => within(ing).getByRole('combobox', { name: 'Unidade' });
    await u.selectOptions(unit(), 'g');
    expect(weight()).toBeNull();
    await u.selectOptions(unit(), 'unit');
    expect(weight()).toHaveValue('3000');
    await u.selectOptions(unit(), 'g');
    await u.click(save());
    await waitFor(() => {
      expect(recipes.create).toHaveBeenCalledTimes(1);
    });
    const row = (sentContent(recipes).ingredients as Record<string, unknown>[])[0];
    expect(row).not.toHaveProperty('gramsEach');
  });

  it('notConvertible lands on the weight for "un." and on Unidade for "ml"', async () => {
    const u = user();
    const { recipes } = await setup();
    await fillMinimal(u);
    const ing = ingredient(1);
    const issue = {
      status: 400,
      code: 'INVALID_RECIPE',
      issues: [{ code: 'notConvertible', path: 'ingredients[0].unit' }],
    };
    recipes.create.mockResolvedValueOnce({ ok: false, error: issue });
    await u.selectOptions(within(ing).getByRole('combobox', { name: 'Unidade' }), 'unit');
    await u.clear(within(ing).getByRole('textbox', { name: 'Quantidade' }));
    await u.type(within(ing).getByRole('textbox', { name: 'Quantidade' }), '2');
    await u.click(save());
    const weight = await within(ing).findByRole('textbox', {
      name: E('ingredients.gramsEach'),
    });
    await waitFor(() => {
      expect(weight).toHaveFocus();
    });
    expect(weight).toHaveAccessibleDescription(
      new RegExp(E('issues.notConvertibleEach').replace('.', '\\.')),
    );
    recipes.create.mockResolvedValueOnce({ ok: false, error: issue });
    await u.selectOptions(within(ing).getByRole('combobox', { name: 'Unidade' }), 'ml');
    await u.click(save());
    await waitFor(() => {
      expect(within(ing).getByRole('combobox', { name: 'Unidade' })).toHaveAccessibleDescription(
        E('issues.notConvertible'),
      );
    });
    expect(within(ing).getByRole('combobox', { name: 'Unidade' })).toHaveFocus();
  });

  it('sends the weight when set', async () => {
    const u = user();
    const { recipes } = await setup();
    await fillMinimal(u);
    const ing = ingredient(1);
    await u.selectOptions(within(ing).getByRole('combobox', { name: 'Unidade' }), 'unit');
    await u.clear(within(ing).getByRole('textbox', { name: 'Quantidade' }));
    await u.type(within(ing).getByRole('textbox', { name: 'Quantidade' }), '2');
    await u.type(within(ing).getByRole('textbox', { name: E('ingredients.gramsEach') }), '60,5');
    await u.click(save());
    await waitFor(() => {
      expect(recipes.create).toHaveBeenCalledTimes(1);
    });
    const row = (sentContent(recipes).ingredients as Record<string, unknown>[])[0];
    expect(row?.gramsEach).toBe(60.5);
  });
});

describe('026f AC7: step order', () => {
  const stepsOf = () =>
    screen
      .getAllByRole('textbox', { name: /^Passo \d+$/ })
      .map((x) => (x as HTMLTextAreaElement).value);

  const announced = () =>
    screen
      .getAllByRole('status')
      .map((n) => n.textContent)
      .join(' ');

  async function threeSteps(u: U) {
    await u.type(screen.getByRole('textbox', { name: 'Passo 1' }), 'A');
    await u.click(screen.getByRole('button', { name: 'Adicionar passo' }));
    await u.type(screen.getByRole('textbox', { name: 'Passo 2' }), 'B');
    await u.click(screen.getByRole('button', { name: 'Adicionar passo' }));
    await u.type(screen.getByRole('textbox', { name: 'Passo 3' }), 'C');
  }

  it('has no move buttons for a single step', async () => {
    await setup();
    expect(screen.queryByRole('button', { name: /^(Subir|Descer) passo/ })).toBeNull();
  });

  it('offers Subir/Descer at the right places with the label in the name', async () => {
    const u = user();
    await setup();
    await threeSteps(u);
    expect(screen.queryByRole('button', { name: 'Subir passo 1' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Descer passo 1' })).toHaveTextContent('Descer');
    expect(screen.getByRole('button', { name: 'Subir passo 2' })).toHaveTextContent('Subir');
    expect(screen.getByRole('button', { name: 'Descer passo 2' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Subir passo 3' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Descer passo 3' })).toBeNull();
  });

  it('swaps with the neighbour, keeps focus, announces, and the error follows the step', async () => {
    const u = user();
    const { recipes } = await setup();
    await threeSteps(u);
    await u.click(screen.getByRole('button', { name: 'Subir passo 3' }));
    expect(stepsOf()).toEqual(['A', 'C', 'B']);
    expect(screen.getByRole('button', { name: 'Subir passo 2' })).toHaveFocus();
    expect(announced()).toContain('Passo movido para a posição 2.');
    await u.click(screen.getByRole('button', { name: 'Subir passo 2' }));
    expect(stepsOf()).toEqual(['C', 'A', 'B']);
    // the moved step is first: no Subir any more, focus goes to its other button
    expect(screen.getByRole('button', { name: 'Descer passo 1' })).toHaveFocus();
    expect(announced()).toContain('Passo movido para a posição 1.');
    // an error on a step travels with it
    await u.click(screen.getByRole('textbox', { name: 'Passo 1' }));
    await u.paste('x'.repeat(601));
    await u.click(save());
    expect(recipes.create).not.toHaveBeenCalled();
    await u.click(screen.getByRole('button', { name: 'Descer passo 1' }));
    expect(screen.getByRole('textbox', { name: 'Passo 2' })).toHaveAccessibleDescription(
      'Usa no máximo 600 caracteres.',
    );
    expect(screen.getByRole('textbox', { name: 'Passo 1' })).toHaveValue('A');
  });
});

describe('026f AC8, AC9: notes and source', () => {
  it('sends notes with line breaks and a source with a url', async () => {
    const u = user();
    const { recipes } = await setup();
    await fillMinimal(u);
    const notes = screen.getByRole('textbox', { name: E('notes') });
    expect(notes).toHaveAttribute('rows', '3');
    expect(notes).toHaveAccessibleDescription(E('notesHint'));
    await u.type(notes, 'Uma{enter}Duas');
    const source = screen.getByRole('group', { name: E('source.title') });
    await u.type(within(source).getByRole('textbox', { name: 'Nome' }), 'Livro');
    const url = within(source).getByRole('textbox', { name: 'Endereço' });
    expect(url).toHaveAttribute('type', 'url');
    expect(url).toHaveAttribute('inputmode', 'url');
    await u.type(url, 'https://example.org/a');
    await u.click(save());
    await waitFor(() => {
      expect(recipes.create).toHaveBeenCalledTimes(1);
    });
    const c = sentContent(recipes);
    expect(c.notes).toBe('Uma\nDuas');
    expect(c.source).toEqual({ label: 'Livro', url: 'https://example.org/a' });
  });

  it('blank notes and source leave the keys out', async () => {
    const u = user();
    const { recipes } = await setup();
    await fillMinimal(u);
    await u.click(save());
    await waitFor(() => {
      expect(recipes.create).toHaveBeenCalledTimes(1);
    });
    const c = sentContent(recipes);
    expect(c).not.toHaveProperty('notes');
    expect(c).not.toHaveProperty('source');
    expect(Object.keys(recipes.create.mock.calls[0] ?? [])).toEqual(['0']);
  });

  it('a url without a name, a bad url and a long url show their messages', async () => {
    const u = user();
    const { recipes } = await setup();
    await fillMinimal(u);
    const source = screen.getByRole('group', { name: E('source.title') });
    const label = within(source).getByRole('textbox', { name: 'Nome' });
    const url = within(source).getByRole('textbox', { name: 'Endereço' });
    await u.type(url, 'http://example.org');
    await u.click(save());
    expect(recipes.create).not.toHaveBeenCalled();
    expect(label).toHaveAccessibleDescription('Preenche este campo.');
    expect(label).toHaveFocus();
    expect(url).toHaveAccessibleDescription(
      `Usa um endereço que comece por https://. ${E('source.urlHint')}`,
    );
    await u.clear(url);
    await u.type(label, 'Livro');
    await u.click(url);
    await u.paste(`https://${'a'.repeat(300)}`);
    await u.click(save());
    expect(url).toHaveAccessibleDescription(`Usa no máximo 300 caracteres. ${E('source.urlHint')}`);
  });

  it('axe clean with errors shown', async () => {
    const u = user();
    await setup();
    const source = screen.getByRole('group', { name: E('source.title') });
    await u.type(within(source).getByRole('textbox', { name: 'Endereço' }), 'http://x');
    await u.click(save());
    await waitFor(() => {
      expect(screen.getAllByText('Preenche este campo.').length).toBeGreaterThan(0);
    });
    expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
  });
});

describe('026f AC10, AC12: the edit screen', () => {
  const recipe = (): RecipeDetail => {
    const r = structuredClone(R_FEIJOADA);
    return {
      ...r,
      content: {
        ...r.content,
        tags: ['packable', 'breakfast', 'stewed'],
        ingredients: r.content.ingredients.map((i) =>
          i.unit === 'unit' ? { ...i, gramsEach: 120 } : i,
        ),
      },
    };
  };
  const edit = () => setup({ details: [recipe()], path: '/receitas/r-001/editar' });

  it('prefills equipment, tags, notes, source and weight; saves unchanged', async () => {
    const u = user();
    const { recipes } = await edit();
    expect(screen.getByRole('checkbox', { name: 'Forno' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Bimby' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Micro-ondas' })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Dá para a marmita' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Estufado' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Pequeno-almoço' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Lanche' })).not.toBeChecked();
    expect(screen.getByRole('textbox', { name: E('notes') })).toHaveValue(
      'Fica melhor no dia seguinte.',
    );
    expect(screen.getByRole('textbox', { name: 'Endereço' })).toHaveValue(
      'https://example.com/receita',
    );
    expect(
      within(ingredient(3)).getByRole('textbox', { name: E('ingredients.gramsEach') }),
    ).toHaveValue('120');
    await u.click(save());
    await waitFor(() => {
      expect(recipes.update).toHaveBeenCalledTimes(1);
    });
    const [, content] = recipes.update.mock.calls[0] ?? [];
    expect(content).toEqual(recipe().content);
    expect(recipes.update.mock.calls[0]).toHaveLength(3);
    expect(recipes.update.mock.calls[0]?.[2]).toBe(1);
  });

  const invalid = (issues: { code: string; path: string }[]) => ({
    ok: false as const,
    error: { status: 400, code: 'INVALID_RECIPE', issues },
  });

  it('(a) 400 with issues on Doses and Passo 2: both inline, Doses focused, values kept', async () => {
    const u = user();
    const { recipes } = await edit();
    recipes.update.mockResolvedValueOnce(
      invalid([
        { code: 'outOfBounds', path: 'servings' },
        { code: 'blank', path: 'steps[1]' },
      ]),
    );
    await u.click(save());
    const servings = await screen.findByRole('textbox', { name: E('servings') });
    await waitFor(() => {
      expect(servings).toHaveFocus();
    });
    expect(servings).toHaveAccessibleDescription(/Usa um número inteiro/);
    expect(screen.getByRole('textbox', { name: 'Passo 2' })).toHaveAccessibleDescription(
      'Preenche este campo.',
    );
    expect(servings).toHaveValue('2');
    expect(nome()).toHaveValue('Feijoada teste');
    expect(save()).toBeInTheDocument();
  });

  it('(b) 409 name taken lands on Nome', async () => {
    const u = user();
    const { recipes } = await edit();
    recipes.update.mockResolvedValueOnce({
      ok: false,
      error: { status: 409, code: 'RECIPE_NAME_TAKEN' },
    });
    await u.click(save());
    await waitFor(() => {
      expect(nome()).toHaveAccessibleDescription('Já há uma receita da casa com este nome.');
    });
    expect(nome()).toHaveFocus();
  });

  it('(c) 413 and (d) every generic failure show their notices and keep the values', async () => {
    const u = user();
    const { recipes } = await edit();
    const cases: [RecipeSaveError | 'reject', string][] = [
      [{ status: 413 }, E('errors.tooBig')],
      ['reject', E('errors.failed')],
      [{ status: 500 }, E('errors.failed')],
      [{ status: 400, code: 'INVALID_BODY' }, E('errors.failed')],
      [{ status: 400, code: 'INVALID_RECIPE' }, E('errors.failed')],
      [{ status: 200 }, E('errors.failed')],
      ['network', E('errors.failed')],
    ];
    for (const [error, text] of cases) {
      if (error === 'reject') recipes.update.mockRejectedValueOnce(new Error('boom'));
      else recipes.update.mockResolvedValueOnce({ ok: false, error });
      await u.click(save());
      expect(await screen.findByText(text)).toBeInTheDocument();
      expect(nome()).toHaveValue('Feijoada teste');
      await waitFor(() => {
        expect(save()).toHaveTextContent(E('save'));
      });
    }
  });
});
