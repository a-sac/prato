import { QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { markSignedOut } from '@/auth/continuation';
import { t } from '@/i18n';
import { createQueryClient } from '@/lib/query-client';
import type { RecipeDetail, RecipeSaveError } from '@/recipes/api';
import { createAppRouter } from '@/router';
import { FAKE_ME, fakeAuth } from '@/test/fake-auth';
import { R_FEIJOADA, R_SOPA, fakeRecipes } from '@/test/fake-recipes';

const R = (k: string) => t(`screens.recipes.${k}` as never);
const E = (k: string) => t(`screens.recipes.editor.${k}` as never);

afterEach(() => {
  cleanup();
  markSignedOut(false);
  vi.restoreAllMocks();
  vi.useRealTimers();
  onlineManager.setOnline(true);
  document.title = '';
});

const fresh = (): RecipeDetail[] => [R_FEIJOADA, R_SOPA].map((d) => structuredClone(d));

async function setup({
  details = fresh(),
  path = '/receitas/r-001',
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
const removeBtn = () => screen.getByRole('button', { name: R('remove') });
const q = (name: string) => screen.queryByRole('button', { name });
const editLink = () => screen.queryByRole('link', { name: R('edit') });

async function removed(u: ReturnType<typeof user>) {
  const ctx = await setup();
  await screen.findByRole('button', { name: R('remove') });
  await u.click(removeBtn());
  await screen.findByRole('button', { name: R('undo') });
  return ctx;
}

describe('remove (AC1, AC2)', () => {
  it('last control, described by the hint, only for an unarchived recipe', async () => {
    await setup();
    const btn = await screen.findByRole('button', { name: R('remove') });
    expect(btn).toHaveAccessibleDescription(R('removeHint'));
    const last = Array.from(document.querySelectorAll('main button, main a')).pop();
    expect(last).toBe(btn);
    expect(editLink()).toBeInTheDocument();
  });

  it('sends one DELETE, shows the removed state, focuses Desfazer, invalidates the list', async () => {
    const u = user();
    const { recipes, queryClient, details } = await setup();
    await screen.findByRole('button', { name: R('remove') });
    const spy = vi.spyOn(queryClient, 'invalidateQueries');
    let release: () => void = () => undefined;
    recipes.archive.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => {
            if (details[0]) details[0].archived = true;
            resolve({ ok: true });
          };
        }),
    );
    await u.click(removeBtn());
    const pending = screen.getByRole('button', { name: R('removing') });
    expect(pending).toHaveAttribute('aria-disabled', 'true');
    await u.click(pending);
    act(() => {
      release();
    });
    const undo = await screen.findByRole('button', { name: R('undo') });
    expect(recipes.archive).toHaveBeenCalledTimes(1);
    expect(recipes.archive).toHaveBeenCalledWith('r-001');
    expect(screen.getByText(R('removed'))).toBeInTheDocument();
    await waitFor(() => {
      expect(undo).toHaveFocus();
    });
    expect(editLink()).toBeNull();
    expect(q(R('remove'))).toBeNull();
    expect(screen.getByText('Fica melhor no dia seguinte.')).toBeInTheDocument();
    expect(spy).toHaveBeenCalledWith({ queryKey: ['recipes'] });
  });
});

describe('no timer (AC3)', () => {
  it('stays after 60 s, after blur and after an archived refetch; a partner restore clears it', async () => {
    const u = user();
    const { queryClient, details } = await removed(u);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    (document.activeElement as HTMLElement).blur();
    await queryClient.refetchQueries({ queryKey: ['recipes'] });
    expect(screen.getByText(R('removed'))).toBeInTheDocument();
    expect(screen.getByRole('button', { name: R('undo') })).toBeInTheDocument();
    const d = details[0];
    if (!d) throw new Error('x');
    d.archived = false;
    await queryClient.refetchQueries({ queryKey: ['recipes'] });
    await waitFor(() => {
      expect(editLink()).toBeInTheDocument();
    });
    expect(screen.queryByText(R('removed'))).toBeNull();
    expect(q(R('undo'))).toBeNull();
  });
});

describe('restore (AC4, AC5)', () => {
  it('Desfazer restores, announces, and focuses Editar receita', async () => {
    const u = user();
    const { recipes } = await removed(u);
    await u.click(screen.getByRole('button', { name: R('undo') }));
    expect(await screen.findByText(R('restored'))).toBeInTheDocument();
    expect(recipes.restore).toHaveBeenCalledWith('r-001');
    expect(recipes.restore).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      expect(editLink()).toHaveFocus();
    });
    expect(q(R('remove'))).toBeInTheDocument();
    expect(screen.queryByText(R('removed'))).toBeNull();
  });

  it('an archived load shows the notice and Repor receita, which restores', async () => {
    const u = user();
    const details = fresh();
    const d = details[0];
    if (!d) throw new Error('x');
    d.archived = true;
    const { recipes } = await setup({ details });
    expect(await screen.findByText(R('archived'))).toBeInTheDocument();
    expect(q(R('undo'))).toBeNull();
    expect(editLink()).toBeNull();
    expect(q(R('remove'))).toBeNull();
    await u.click(screen.getByRole('button', { name: R('restore') }));
    expect(await screen.findByText(R('restored'))).toBeInTheDocument();
    expect(recipes.restore).toHaveBeenCalledTimes(1);
  });

  it('a 200 without a rev is the generic failure', async () => {
    const u = user();
    const { recipes } = await removed(u);
    recipes.restore.mockResolvedValueOnce({ ok: false, error: { status: 200 } });
    await u.click(screen.getByRole('button', { name: R('undo') }));
    expect(await screen.findByText(R('restoreFailed'))).toBeInTheDocument();
  });
});

describe('failures (AC6)', () => {
  const cases: [string, 'archive' | 'restore', RecipeSaveError, string][] = [
    ['network', 'archive', 'network', R('removeFailed')],
    ['5xx', 'archive', { status: 503 }, R('removeFailed')],
    ['network', 'restore', 'network', R('restoreFailed')],
    ['name taken', 'restore', { status: 409, code: 'RECIPE_NAME_TAKEN' }, R('restoreNameTaken')],
    ['limit', 'restore', { status: 409, code: 'RECIPE_LIMIT' }, E('errors.limit')],
  ];

  it.each(cases)(
    '%s on %s shows only catalog copy, keeps focus, then recovers',
    async (_n, kind, error, copy) => {
      const u = user();
      const ctx = await setup();
      await screen.findByRole('button', { name: R('remove') });
      if (kind === 'restore') {
        await u.click(removeBtn());
        await screen.findByRole('button', { name: R('undo') });
        ctx.recipes.restore.mockResolvedValueOnce({ ok: false, error });
        await u.click(screen.getByRole('button', { name: R('undo') }));
      } else {
        ctx.recipes.archive.mockResolvedValueOnce({ ok: false, error });
        await u.click(removeBtn());
      }
      const alert = await screen.findByText(copy);
      expect(alert.closest('[role="alert"]')).not.toBeNull();
      const btn = screen.getByRole('button', {
        name: kind === 'archive' ? R('remove') : R('undo'),
      });
      expect(btn).not.toHaveAttribute('aria-disabled');
      // the next attempt clears the notice
      await u.click(btn);
      await waitFor(() => {
        expect(screen.queryByText(copy)).toBeNull();
      });
    },
  );

  it('404 refetches into the not-found state; 401 invalidates me', async () => {
    const u = user();
    const { recipes, details, queryClient } = await setup();
    await screen.findByRole('button', { name: R('remove') });
    const spy = vi.spyOn(queryClient, 'invalidateQueries');
    recipes.archive.mockResolvedValueOnce({ ok: false, error: { status: 401 } });
    await u.click(removeBtn());
    await waitFor(() => {
      expect(spy).toHaveBeenCalledWith({ queryKey: ['me'] });
    });
    recipes.archive.mockImplementationOnce(() => {
      details.splice(0, 1);
      return Promise.resolve({ ok: false, error: { status: 404 } });
    });
    await u.click(removeBtn());
    expect(await screen.findByText(R('notFound.title'))).toBeInTheDocument();
  });
});

describe('idempotent and offline (AC7, AC8)', () => {
  it('an already archived recipe answering ok is the removed state, never both states', async () => {
    const u = user();
    const { details } = await setup();
    await screen.findByRole('button', { name: R('remove') });
    const d = details[0];
    if (!d) throw new Error('x');
    d.archived = true; // the partner was first
    await u.click(removeBtn());
    await screen.findByRole('button', { name: R('undo') });
    expect(editLink()).toBeNull();
  });

  it('offline: aria-disabled, hinted, sends nothing; back online it works', async () => {
    const u = user();
    const { recipes } = await setup();
    await screen.findByRole('button', { name: R('remove') });
    act(() => {
      onlineManager.setOnline(false);
    });
    const btn = removeBtn();
    expect(btn).toHaveAttribute('aria-disabled', 'true');
    expect(btn).toHaveAccessibleDescription(`${R('removeHint')} ${R('lifecycleOffline')}`);
    await u.click(btn);
    expect(recipes.archive).not.toHaveBeenCalled();
    act(() => {
      onlineManager.setOnline(true);
    });
    await u.click(removeBtn());
    await screen.findByRole('button', { name: R('undo') });
    act(() => {
      onlineManager.setOnline(false);
    });
    expect(screen.getByRole('button', { name: R('undo') })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    await u.click(screen.getByRole('button', { name: R('undo') }));
    expect(recipes.restore).not.toHaveBeenCalled();
  });

  it('axe is clean in the removed state', async () => {
    const u = user();
    await removed(u);
    const res = await axe.run(document.body, { rules: { 'color-contrast': { enabled: false } } });
    expect(res.violations).toEqual([]);
  });
});

describe('editor restore (AC9)', () => {
  const archivedOnSave = { status: 409, code: 'RECIPE_ARCHIVED' };

  it('offers Repor receita after the notice, keeps values and rev, focuses Guardar', async () => {
    const u = user();
    const { recipes } = await setup({ path: '/receitas/r-001/editar' });
    const nome = (await screen.findAllByRole('textbox', { name: 'Nome' }))[0];
    if (!nome) throw new Error('x');
    await u.clear(nome);
    await u.type(nome, 'Outro nome');
    recipes.update.mockResolvedValueOnce({ ok: false, error: archivedOnSave });
    await u.click(screen.getByRole('button', { name: E('save') }));
    expect(await screen.findByText(E('errors.archived'))).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: R('restore') }));
    expect(await screen.findByText(E('restoredSave'))).toBeInTheDocument();
    expect(screen.queryByText(E('errors.archived'))).toBeNull();
    expect(q(R('restore'))).toBeNull();
    await waitFor(() => {
      expect(screen.getByRole('button', { name: E('save') })).toHaveFocus();
    });
    expect(nome).toHaveValue('Outro nome');
    await u.click(screen.getByRole('button', { name: E('save') }));
    await waitFor(() => {
      expect(recipes.update).toHaveBeenCalledTimes(2);
    });
    expect(recipes.update.mock.calls[1]?.[2]).toBe(1);
  });

  it('404 on save has no restore button; a restore failure shows the lifecycle copy', async () => {
    const u = user();
    const { recipes } = await setup({ path: '/receitas/r-001/editar' });
    await screen.findAllByRole('textbox', { name: 'Nome' });
    recipes.update.mockResolvedValueOnce({ ok: false, error: { status: 404 } });
    await u.click(screen.getByRole('button', { name: E('save') }));
    await screen.findByText(E('errors.archived'));
    expect(q(R('restore'))).toBeNull();

    recipes.update.mockResolvedValueOnce({ ok: false, error: archivedOnSave });
    await u.click(screen.getByRole('button', { name: E('save') }));
    await screen.findByRole('button', { name: R('restore') });
    recipes.restore.mockResolvedValueOnce({ ok: false, error: 'network' });
    await u.click(screen.getByRole('button', { name: R('restore') }));
    expect(await screen.findByText(R('restoreFailed'))).toBeInTheDocument();
    expect(screen.getByRole('button', { name: R('restore') })).toBeInTheDocument();
  });
});

describe('privacy', () => {
  it('the calls carry only the recipe id', async () => {
    const u = user();
    const { recipes } = await removed(u);
    await u.click(screen.getByRole('button', { name: R('undo') }));
    await screen.findByText(R('restored'));
    expect(recipes.archive.mock.calls).toEqual([['r-001']]);
    expect(recipes.restore.mock.calls).toEqual([['r-001']]);
  });
});
