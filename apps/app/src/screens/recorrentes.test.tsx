import { QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HouseholdProduct } from '@prato/domain';
import { t } from '@/i18n';
import { createQueryClient } from '@/lib/query-client';
import { createAppRouter } from '@/router';
import type { ProductsApi, SetRecurringResult } from '@/shopping/api';
import { FAKE_ME, fakeAuth } from '@/test/fake-auth';
import { fakeShopping } from '@/test/fake-shopping';

// The product index and combobox are lazy chunks: a cold first load can exceed the 5 s default.
vi.setConfig({ testTimeout: 30_000 });

afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
});

const rec = (key: string, everyWeeks: 1 | 2 | 4, qty: number): HouseholdProduct => ({
  key,
  custom: null,
  usage: { freq: 0, lastWeek: null },
  recurring: { everyWeeks, qty, from: '2026-12-07' },
});
const LEITE = 'food:leite-meio-gordo';
const ARROZ = 'food:arroz-cru';

async function setup(rows: HouseholdProduct[], over: Partial<ProductsApi> = {}, offline = false) {
  const setRecurring = vi.fn<ProductsApi['setRecurring']>((key, recurring) => {
    const at = rows.findIndex((r) => r.key === key);
    const row = rows[at];
    if (!row) return Promise.resolve({ ok: false, error: { status: 404 } } as SetRecurringResult);
    const saved = {
      ...row,
      recurring: recurring ? { ...recurring, from: '2026-12-07' } : null,
    };
    rows[at] = saved;
    return Promise.resolve({ ok: true, row: saved });
  });
  const api: ProductsApi = {
    list: vi.fn(() => Promise.resolve([...rows])),
    create: vi.fn(),
    setRecurring,
    ...over,
  };
  const queryClient = createQueryClient();
  queryClient.setDefaultOptions({ queries: { staleTime: 30_000, retry: false } });
  if (offline) onlineManager.setOnline(false);
  const history = createMemoryHistory({ initialEntries: ['/compras/recorrentes'] });
  const router = createAppRouter({ history, queryClient, auth: fakeAuth(FAKE_ME), products: api });
  await router.load();
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { api, setRecurring, router };
}

const r = (k: string, v?: Record<string, string | number>) =>
  t(`screens.shopping.recurring.${k}` as Parameters<typeof t>[0], v);
const row = async (name: string) =>
  within(await screen.findByRole('group', { name }, { timeout: 15_000 }));

describe('Recorrentes (041e)', () => {
  it('shows the empty state', async () => {
    await setup([]);
    expect(await screen.findByText(r('emptyTitle'), {}, { timeout: 15_000 })).toBeInTheDocument();
    expect(screen.getByText(r('emptyBody'))).toBeInTheDocument();
  });

  it('lists rows with name, aisle, frequency and quantity; next date only when every > 1', async () => {
    await setup([rec(LEITE, 2, 1000), rec(ARROZ, 1, 500)]);
    const leite = await row('Leite meio-gordo');
    expect(leite.getByRole('combobox', { name: r('frequency') })).toHaveValue('2');
    expect(leite.getByText(/1000 ml|1\s?000 ml/)).toBeInTheDocument();
    expect(leite.getByText(/Próxima vez: semana de \d+ de \w+/)).toBeInTheDocument();
    const arroz = await row('Arroz cru');
    expect(arroz.queryByText(/Próxima vez/)).toBeNull();
  });

  it('the stepper saves on the kitchen grid and the select saves the frequency', async () => {
    const user = userEvent.setup();
    const { setRecurring } = await setup([rec(LEITE, 1, 1000)]);
    const leite = await row('Leite meio-gordo');
    await user.click(
      leite.getByRole('button', { name: r('increase', { name: 'Leite meio-gordo' }) }),
    );
    await waitFor(() => {
      expect(setRecurring).toHaveBeenCalledWith(LEITE, { everyWeeks: 1, qty: 1025 });
    });
    await user.selectOptions(leite.getByRole('combobox', { name: r('frequency') }), '4');
    await waitFor(() => {
      expect(setRecurring).toHaveBeenLastCalledWith(LEITE, { everyWeeks: 4, qty: 1025 });
    });
  });

  it('rolls back and shows an error notice when saving fails', async () => {
    const user = userEvent.setup();
    await setup([rec(LEITE, 1, 1000)], {
      setRecurring: () => Promise.resolve({ ok: false, error: { status: 500 } }),
    });
    const leite = await row('Leite meio-gordo');
    await user.click(
      leite.getByRole('button', { name: r('increase', { name: 'Leite meio-gordo' }) }),
    );
    expect(await screen.findByText(r('saveFailed'))).toBeInTheDocument();
    expect(leite.getByText(/1000 ml|1\s?000 ml/)).toBeInTheDocument();
  });

  it('"Deixar de repetir" removes the row; "Desfazer" is focused and restores the previous value', async () => {
    const user = userEvent.setup();
    const { setRecurring } = await setup([rec(LEITE, 2, 1000)]);
    const leite = await row('Leite meio-gordo');
    await user.click(leite.getByRole('button', { name: new RegExp(r('stop')) }));
    expect(setRecurring).toHaveBeenCalledWith(LEITE, null);
    const undo = await screen.findByRole('button', { name: r('undo') });
    expect(screen.getByText(r('stopped', { name: 'Leite meio-gordo' }))).toBeInTheDocument();
    await waitFor(() => {
      expect(undo).toHaveFocus();
    });
    await user.click(undo);
    await waitFor(() => {
      expect(setRecurring).toHaveBeenLastCalledWith(LEITE, { everyWeeks: 2, qty: 1000 });
    });
    expect(await row('Leite meio-gordo')).toBeTruthy();
  });

  it('offline: controls are disabled and a notice explains why', async () => {
    const { setRecurring } = await setup([rec(LEITE, 1, 1000)], {}, true);
    const leite = await row('Leite meio-gordo');
    expect(leite.getByRole('combobox', { name: r('frequency') })).toBeDisabled();
    const inc = leite.getByRole('button', { name: r('increase', { name: 'Leite meio-gordo' }) });
    expect(inc).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(inc);
    expect(setRecurring).not.toHaveBeenCalled();
    expect(screen.getByText(r('needsConnection'))).toBeInTheDocument();
  });

  it('shows the loading skeleton until the list arrives, then the empty state', async () => {
    let resolve: (rows: HouseholdProduct[]) => void = () => undefined;
    const list = vi.fn<ProductsApi['list']>(
      () =>
        new Promise<HouseholdProduct[]>((res) => {
          resolve = res;
        }),
    );
    await setup([], { list });
    expect(await screen.findByText(t('states.loading'))).toBeInTheDocument();
    expect(screen.getByText(t('states.loading')).closest('[role="status"]')).not.toBeNull();
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.queryByRole('group')).not.toBeInTheDocument();
    resolve([]);
    expect(await screen.findByText(r('emptyTitle'), {}, { timeout: 15_000 })).toBeInTheDocument();
    expect(screen.queryByText(t('states.loading'))).not.toBeInTheDocument();
  });

  it('keeps the focus on "Desfazer" while the stop is saving, then on the restored row', async () => {
    const user = userEvent.setup();
    let release: () => void = () => undefined;
    const rows = [rec(LEITE, 2, 1000)];
    const setRecurring = vi.fn<ProductsApi['setRecurring']>(
      (_key, recurring) =>
        new Promise<SetRecurringResult>((res) => {
          release = () => {
            const saved: HouseholdProduct = {
              ...rec(LEITE, 2, 1000),
              recurring: recurring ? { ...recurring, from: '2026-12-07' } : null,
            };
            rows[0] = saved;
            res({ ok: true, row: saved });
          };
        }),
    );
    await setup(rows, { setRecurring });
    const leite = await row('Leite meio-gordo');
    await user.click(leite.getByRole('button', { name: new RegExp(r('stop')) }));
    const undo = await screen.findByRole('button', { name: r('undo') });
    expect(undo).toHaveFocus();
    await waitFor(() => {
      expect(setRecurring).toHaveBeenCalledTimes(1);
    });
    release();
    await user.click(undo);
    await waitFor(() => {
      expect(setRecurring).toHaveBeenCalledTimes(2);
    });
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Leite meio-gordo' })).toHaveFocus();
    });
    release();
  });

  it('a load failure shows an error with retry', async () => {
    const user = userEvent.setup();
    const list = vi
      .fn<ProductsApi['list']>()
      .mockRejectedValueOnce(new Error('x'))
      .mockResolvedValue([]);
    await setup([], { list });
    expect(await screen.findByText(r('loadFailed'), {}, { timeout: 15_000 })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: t('states.error.retry') }));
    expect(await screen.findByText(r('emptyTitle'))).toBeInTheDocument();
  });

  it('adds a product weekly with the smallest pack and has no axe violations', async () => {
    const user = userEvent.setup();
    const rows = [rec(ARROZ, 1, 500), { ...rec(LEITE, 1, 1000), recurring: null }];
    const { setRecurring } = await setup(rows);
    const input = await screen.findByRole('combobox', { name: r('add') }, { timeout: 15_000 });
    await user.type(input, 'Leite meio');
    await user.click(await screen.findByRole('option', { name: /Leite meio-gordo/ }));
    await waitFor(() => {
      expect(setRecurring).toHaveBeenCalledWith(LEITE, { everyWeeks: 1, qty: 1000 });
    });
    await row('Leite meio-gordo');
    const res = await axe.run(document.body, { rules: { 'color-contrast': { enabled: false } } });
    expect(res.violations).toEqual([]);
  });

  it('Compras links to the screen', async () => {
    const queryClient = createQueryClient();
    const router = createAppRouter({
      history: createMemoryHistory({ initialEntries: ['/compras'] }),
      queryClient,
      auth: fakeAuth(FAKE_ME),
      shopping: fakeShopping(),
    });
    await router.load();
    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    const link = await screen.findByRole('link', { name: r('link') });
    expect(link).toHaveAttribute('href', '/compras/recorrentes');
  });
});
