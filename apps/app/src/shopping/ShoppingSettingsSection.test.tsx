import { QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { t } from '@/i18n';
import { createQueryClient } from '@/lib/query-client';
import { createAppRouter } from '@/router';
import { FAKE_ME, fakeAuth } from '@/test/fake-auth';
import { fakeContext } from '@/test/fake-context';
import { fakeStores } from '@/test/fake-stores';
import { shoppingSetupStep } from './setup-step';
import type { Store } from './stores-api';

vi.setConfig({ testTimeout: 30_000 });
afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
});

const S = (key: string) => t(`screens.shopping.stores.settings.${key}` as Parameters<typeof t>[0]);
const UM: Store = { id: '00000000-0000-4000-8000-0000000000a1', name: 'Loja Um' };
const DOIS: Store = { id: '00000000-0000-4000-8000-0000000000a2', name: 'Loja Dois' };

async function setup(ctx = fakeContext(), offline = false) {
  const queryClient = createQueryClient();
  queryClient.setDefaultOptions({ queries: { staleTime: 30_000, retry: false } });
  if (offline) onlineManager.setOnline(false);
  const router = createAppRouter({
    history: createMemoryHistory({ initialEntries: ['/compras/lojas'] }),
    queryClient,
    auth: fakeAuth(FAKE_ME),
    stores: fakeStores([UM, DOIS]),
    context: ctx,
  });
  await router.load();
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return ctx;
}

describe('ShoppingSettingsSection (064d)', () => {
  it('saves a budget, announces it, and removes it', async () => {
    const ctx = await setup();
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText(S('budget')), '85,50');
    await user.click(screen.getByRole('button', { name: S('saveBudget') }));
    expect(await screen.findByText(S('budgetSaved'))).toBeInTheDocument();
    expect(ctx.householdOps).toHaveBeenCalledWith([{ op: 'setBudget', cents: 8550 }]);
    await user.click(await screen.findByRole('button', { name: S('removeBudget') }));
    expect(await screen.findByText(S('budgetRemoved'))).toBeInTheDocument();
    expect(ctx.state.context.shopping?.budgetCents ?? null).toBeNull();
  });

  it('rejects out-of-bounds and invalid budgets without a write', async () => {
    const ctx = await setup();
    const user = userEvent.setup();
    const field = await screen.findByLabelText(S('budget'));
    for (const bad of ['5', '1001', 'abc', '']) {
      await user.clear(field);
      if (bad) await user.type(field, bad);
      await user.click(screen.getByRole('button', { name: S('saveBudget') }));
      expect(await screen.findByText(S('badBudget'))).toBeInTheDocument();
    }
    expect(ctx.householdOps).not.toHaveBeenCalled();
  });

  it('sets the main store from live stores and offers "Nenhuma"', async () => {
    const ctx = await setup();
    const user = userEvent.setup();
    const select = await screen.findByLabelText(S('mainStore'));
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual([
      S('none'),
      'Loja Dois',
      'Loja Um',
    ]);
    await user.selectOptions(select, UM.id);
    expect(await screen.findByText(S('mainStoreSaved'))).toBeInTheDocument();
    expect(ctx.state.context.shopping?.mainStoreId).toBe(UM.id);
    await user.selectOptions(select, '');
    await waitFor(() => {
      expect(ctx.state.context.shopping?.mainStoreId ?? null).toBeNull();
    });
  });

  it('shows "Nenhuma" for a stored store that is no longer live', async () => {
    const ctx = fakeContext();
    ctx.state.context = {
      ...ctx.state.context,
      shopping: { budgetCents: 2000, mainStoreId: '00000000-0000-4000-8000-0000000000ff' },
    };
    await setup(ctx);
    expect(await screen.findByLabelText(S('mainStore'))).toHaveValue('');
    expect(screen.getByLabelText(S('budget'))).toHaveValue('20');
  });

  it('says so on a conflict', async () => {
    const ctx = fakeContext();
    ctx.householdOps.mockResolvedValueOnce({
      ok: false,
      error: { status: 409, code: 'CONTEXT_CONFLICT' },
    });
    await setup(ctx);
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText(S('budget')), '30');
    await user.click(screen.getByRole('button', { name: S('saveBudget') }));
    expect(await screen.findByText(S('conflict'))).toBeInTheDocument();
  });

  it('disables the controls offline and shows the notice', async () => {
    const ctx = await setup(fakeContext(), true);
    expect(await screen.findByText(S('needsConnection'))).toBeInTheDocument();
    expect(screen.getByLabelText(S('budget'))).toBeDisabled();
    expect(screen.getByLabelText(S('mainStore'))).toBeDisabled();
    expect(ctx.householdOps).not.toHaveBeenCalled();
  });

  it('passes axe', async () => {
    await setup();
    await screen.findByLabelText(S('budget'));
    expect((await axe.run(document.body)).violations).toEqual([]);
  });

  it('describes the onboarding step and renders standalone', async () => {
    expect(shoppingSetupStep).toMatchObject({ id: 'shopping', scope: 'household' });
    expect(t(shoppingSetupStep.titleKey)).toBe(S('title'));
    const mod = await shoppingSetupStep.load();
    expect(typeof mod.default).toBe('function');
  });
});
