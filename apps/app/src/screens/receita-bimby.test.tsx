import { QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { markSignedOut } from '@/auth/continuation';
import { createQueryClient } from '@/lib/query-client';
import type { RecipeDetail } from '@/recipes/api';
import { createAppRouter } from '@/router';
import { FAKE_ME, fakeAuth } from '@/test/fake-auth';
import { R_FEIJOADA, fakeRecipes } from '@/test/fake-recipes';

// The plain rows only: the catalog autocomplete has its own suite (026h).
vi.mock('@/recipes/use-food-index', () => ({ useFoodIndex: () => undefined }));

const axeOpts = { rules: { 'color-contrast': { enabled: false } } };

afterEach(() => {
  cleanup();
  markSignedOut(false);
  vi.restoreAllMocks();
  onlineManager.setOnline(true);
  document.title = '';
});

const withBimby = (): RecipeDetail => structuredClone(R_FEIJOADA);
const withoutBimby = (): RecipeDetail => {
  const r = structuredClone(R_FEIJOADA);
  const content: Record<string, unknown> = { ...r.content };
  delete content.bimby;
  return { ...r, content: content as unknown as RecipeDetail['content'] };
};

async function setup(detail: RecipeDetail) {
  const recipes = fakeRecipes([detail]);
  const queryClient = createQueryClient();
  const history = createMemoryHistory({
    initialEntries: ['/hoje', `/receitas/${detail.id}/editar`],
  });
  const router = createAppRouter({ history, queryClient, auth: fakeAuth(FAKE_ME), recipes });
  await router.load();
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await screen.findByRole('button', { name: 'Guardar receita' });
  return { recipes };
}

const user = () => userEvent.setup();
const bimbySwitch = () => screen.getByRole('switch', { name: 'Tem versão Bimby' });
const save = () => screen.getByRole('button', { name: 'Guardar receita' });
const sent = (recipes: Awaited<ReturnType<typeof setup>>['recipes']) =>
  recipes.update.mock.calls[0]?.[1] as Record<string, unknown>;

describe('026g: Bimby section', () => {
  it('is after Preparação and before Notas, prefilled on edit when bimby exists', async () => {
    await setup(withBimby());
    const sw = bimbySwitch();
    expect(sw).toBeChecked();
    expect(screen.getByText('Passos e tempos para fazer a receita na Bimby.')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Tempo total na Bimby (min)' })).toHaveValue('45');
    expect(screen.getByRole('textbox', { name: 'Tempo de trabalho na Bimby (min)' })).toHaveValue(
      '10',
    );
    expect(screen.getByRole('textbox', { name: 'Passo Bimby 1' })).toHaveValue(
      'Bimby: programar 30 min.',
    );
    const order = [
      screen.getByRole('textbox', { name: 'Passo 2' }),
      sw,
      screen.getByRole('textbox', { name: 'Notas' }),
    ];
    expect(order[0]?.compareDocumentPosition(sw) ?? 0).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(sw.compareDocumentPosition(order[2] as Node)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('a recipe without one starts off; turning it on starts empty, never copied', async () => {
    const u = user();
    await setup(withoutBimby());
    expect(bimbySwitch()).not.toBeChecked();
    expect(screen.queryByRole('textbox', { name: 'Passo Bimby 1' })).toBeNull();
    await u.click(bimbySwitch());
    expect(screen.getByRole('textbox', { name: 'Passo Bimby 1' })).toHaveValue('');
    expect(screen.getByRole('textbox', { name: 'Tempo total na Bimby (min)' })).toHaveValue('');
    expect(screen.queryByRole('textbox', { name: 'Passo Bimby 2' })).toBeNull();
  });

  it('adds, reorders and saves a Bimby version; the document gets the new order', async () => {
    const u = user();
    const { recipes } = await setup(withoutBimby());
    await u.click(bimbySwitch());
    await u.type(screen.getByRole('textbox', { name: 'Tempo total na Bimby (min)' }), '30');
    await u.type(screen.getByRole('textbox', { name: 'Tempo de trabalho na Bimby (min)' }), '5');
    await u.type(screen.getByRole('textbox', { name: 'Passo Bimby 1' }), 'Picar.');
    await u.click(screen.getByRole('button', { name: 'Adicionar passo Bimby' }));
    await u.type(screen.getByRole('textbox', { name: 'Passo Bimby 2' }), 'Cozer.');
    await u.click(screen.getByRole('button', { name: 'Subir passo Bimby 2' }));
    expect(screen.getAllByRole('status').some((s) => s.textContent.includes('posição 1.'))).toBe(
      true,
    );
    expect(screen.getByRole('textbox', { name: 'Passo Bimby 1' })).toHaveValue('Cozer.');
    await u.click(save());
    await waitFor(() => {
      expect(recipes.update).toHaveBeenCalledTimes(1);
    });
    expect(sent(recipes).bimby).toEqual({
      steps: ['Cozer.', 'Picar.'],
      totalMinutes: 30,
      activeMinutes: 5,
    });
  });

  it('removing a Bimby step keeps the others; off keeps typed values but omits bimby', async () => {
    const u = user();
    const { recipes } = await setup(withBimby());
    await u.click(screen.getByRole('button', { name: 'Adicionar passo Bimby' }));
    await u.type(screen.getByRole('textbox', { name: 'Passo Bimby 2' }), 'Extra.');
    const [firstRemove] = screen.getAllByRole('button', { name: 'Remover passo Bimby' });
    if (!firstRemove) throw new Error('no remove button');
    await u.click(firstRemove);
    expect(screen.getByRole('textbox', { name: 'Passo Bimby 1' })).toHaveValue('Extra.');
    await u.click(bimbySwitch());
    expect(screen.queryByRole('textbox', { name: 'Passo Bimby 1' })).toBeNull();
    await u.click(bimbySwitch());
    expect(screen.getByRole('textbox', { name: 'Passo Bimby 1' })).toHaveValue('Extra.');
    await u.click(bimbySwitch());
    await u.click(save());
    await waitFor(() => {
      expect(recipes.update).toHaveBeenCalledTimes(1);
    });
    expect('bimby' in sent(recipes)).toBe(false);
  });

  it('blank times land on their fields; the first error is focused; axe is clean', async () => {
    const u = user();
    const { recipes } = await setup(withoutBimby());
    await u.click(bimbySwitch());
    await u.click(save());
    expect(recipes.update).not.toHaveBeenCalled();
    const total = screen.getByRole('textbox', { name: 'Tempo total na Bimby (min)' });
    expect(total).toHaveFocus();
    expect(total).toHaveAccessibleDescription(/Preenche este campo\./);
    expect(screen.getByRole('textbox', { name: 'Passo Bimby 1' })).toHaveAccessibleDescription(
      'Escreve pelo menos um passo.',
    );
    const results = await axe.run(document.body, axeOpts);
    expect(results.violations).toEqual([]);
  });

  it('server issues at bimby.* land on the Bimby fields, values kept', async () => {
    const u = user();
    const { recipes } = await setup(withBimby());
    recipes.update.mockResolvedValueOnce({
      ok: false,
      error: {
        status: 400,
        code: 'INVALID_RECIPE',
        issues: [
          { code: 'activeOverTotal', path: 'bimby.activeMinutes', params: { max: 45 } },
          { code: 'tooLong', path: 'bimby.steps[0]', params: { max: 2000 } },
        ],
      },
    });
    await u.click(save());
    const active = await screen.findByRole('textbox', { name: 'Tempo de trabalho na Bimby (min)' });
    await waitFor(() => {
      expect(active).toHaveFocus();
    });
    expect(active).toHaveAccessibleDescription(/não pode ser maior/);
    expect(screen.getByRole('textbox', { name: 'Passo Bimby 1' })).toHaveAccessibleDescription(
      'Usa no máximo 2000 caracteres.',
    );
    expect(screen.getByRole('textbox', { name: 'Tempo total na Bimby (min)' })).toHaveValue('45');
  });

  it('sends exactly the id, content and rev, and leaves the main steps alone', async () => {
    const u = user();
    const { recipes } = await setup(withBimby());
    await u.click(save());
    await waitFor(() => {
      expect(recipes.update).toHaveBeenCalledTimes(1);
    });
    expect(recipes.update.mock.calls[0]).toHaveLength(3);
    expect(sent(recipes).steps).toEqual(R_FEIJOADA.content.steps);
  });
});
