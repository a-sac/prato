import { QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { t } from '@/i18n';
import { createQueryClient } from '@/lib/query-client';
import { createAppRouter } from '@/router';
import type { Store, StoresApi } from '@/shopping/stores-api';
import { FAKE_ME, fakeAuth } from '@/test/fake-auth';
import { fakeContext } from '@/test/fake-context';
import { fakeStores } from '@/test/fake-stores';

vi.setConfig({ testTimeout: 30_000 });

afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
});

const L = (key: string, vars?: Record<string, string | number>) =>
  t(`screens.shopping.stores.${key}` as Parameters<typeof t>[0], vars);
const UM: Store = { id: '00000000-0000-4000-8000-0000000000a1', name: 'Loja Um' };
const DOIS: Store = { id: '00000000-0000-4000-8000-0000000000a2', name: 'Loja Dois' };

async function setup(api: StoresApi, offline = false) {
  const queryClient = createQueryClient();
  queryClient.setDefaultOptions({ queries: { staleTime: 30_000, retry: false } });
  if (offline) onlineManager.setOnline(false);
  const history = createMemoryHistory({ initialEntries: ['/compras/lojas'] });
  const router = createAppRouter({
    history,
    queryClient,
    auth: fakeAuth(FAKE_ME),
    stores: api,
    context: fakeContext(),
  });
  await router.load();
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

describe('Lojas (060d)', () => {
  it('shows the empty state', async () => {
    await setup(fakeStores());
    expect(await screen.findByText(L('emptyTitle'))).toBeInTheDocument();
    expect(screen.getByText(L('emptyBody'))).toBeInTheDocument();
  });

  it('lists the stores, sorted, and passes axe', async () => {
    await setup(fakeStores([UM, DOIS]));
    const items = await screen.findAllByRole('heading', { level: 3 });
    expect(items.map((h) => h.textContent)).toEqual(['Loja Dois', 'Loja Um']);
    const result = await axe.run(document.body);
    expect(result.violations).toEqual([]);
  });

  it('adds a store and clears the field', async () => {
    const api = fakeStores();
    await setup(api);
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText(L('name')), '  Loja Um ');
    await user.click(screen.getByRole('button', { name: L('add') }));
    expect(await screen.findByRole('heading', { name: 'Loja Um' })).toBeInTheDocument();
    expect(api.create).toHaveBeenCalledWith('Loja Um');
    expect(screen.getByLabelText(L('name'))).toHaveValue('');
  });

  it('rejects blank and too long names without calling the server', async () => {
    const api = fakeStores();
    await setup(api);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: L('add') }));
    expect(await screen.findByText(L('blank'))).toBeInTheDocument();
    await user.type(screen.getByLabelText(L('name')), 'x'.repeat(41));
    await user.click(screen.getByRole('button', { name: L('add') }));
    expect(await screen.findByText(L('tooLong'))).toBeInTheDocument();
    expect(api.create).not.toHaveBeenCalled();
  });

  it('shows the limit error from the server', async () => {
    const api = fakeStores();
    vi.mocked(api.create).mockResolvedValueOnce({
      ok: false,
      error: { status: 409, code: 'STORE_LIMIT' },
    });
    await setup(api);
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText(L('name')), 'Outra');
    await user.click(screen.getByRole('button', { name: L('add') }));
    expect(await screen.findByText(L('limit'))).toBeInTheDocument();
  });

  it('renames inline, and shows a clash', async () => {
    const api = fakeStores([UM, DOIS]);
    await setup(api);
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole('button', { name: new RegExp(`${L('rename')} Loja Um`) }),
    );
    const field = screen.getByLabelText(L('renameOf', { name: 'Loja Um' }));
    await user.clear(field);
    await user.type(field, 'loja dois');
    await user.click(screen.getByRole('button', { name: L('save') }));
    expect(await screen.findByText(L('nameTaken'))).toBeInTheDocument();
    await user.clear(field);
    await user.type(field, 'Loja Três');
    await user.click(screen.getByRole('button', { name: L('save') }));
    expect(await screen.findByRole('heading', { name: 'Loja Três' })).toBeInTheDocument();
    expect(api.rename).toHaveBeenLastCalledWith(UM.id, 'Loja Três');
  });

  it('cancels a rename', async () => {
    await setup(fakeStores([UM]));
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: new RegExp(L('rename')) }));
    await user.click(screen.getByRole('button', { name: L('cancel') }));
    expect(screen.getByRole('heading', { name: 'Loja Um' })).toBeInTheDocument();
  });

  it('archives with a focused "Desfazer" that restores the store', async () => {
    const api = fakeStores([UM]);
    await setup(api);
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole('button', { name: L('archive', { name: 'Loja Um' }) }),
    );
    const undo = await screen.findByRole('button', { name: L('undo') });
    expect(screen.getByText(L('archived', { name: 'Loja Um' }))).toBeInTheDocument();
    await waitFor(() => {
      expect(undo).toHaveFocus();
    });
    expect(screen.queryByRole('heading', { name: 'Loja Um' })).not.toBeInTheDocument();
    await user.click(undo);
    expect(await screen.findByRole('heading', { name: 'Loja Um' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: L('undo') })).not.toBeInTheDocument();
  });

  it('ignores a second tap on "Arquivar" while the first is pending', async () => {
    const api = fakeStores([UM]);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const real = vi.mocked(api.archive).getMockImplementation();
    vi.mocked(api.archive).mockImplementationOnce(async (id) => {
      await gate;
      return real ? real(id) : { ok: true };
    });
    await setup(api);
    const user = userEvent.setup();
    const button = await screen.findByRole('button', { name: L('archive', { name: 'Loja Um' }) });
    await user.click(button);
    await user.click(button);
    release();
    expect(await screen.findByRole('button', { name: L('undo') })).toBeInTheDocument();
    expect(api.archive).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(L('saveFailed'))).not.toBeInTheDocument();
  });

  it('shows an error with retry when loading fails', async () => {
    const api = fakeStores([UM]);
    vi.mocked(api.list).mockRejectedValueOnce(new Error('x'));
    await setup(api);
    expect(await screen.findByText(L('loadFailed'))).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: t('states.error.retry') }));
    expect(await screen.findByRole('heading', { name: 'Loja Um' })).toBeInTheDocument();
  });

  it('keeps the list and the Desfazer notice when a background refetch fails', async () => {
    const api = fakeStores([UM, DOIS]);
    await setup(api);
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole('button', { name: L('archive', { name: 'Loja Um' }) }),
    );
    vi.mocked(api.list).mockRejectedValue(new Error('x'));
    await user.click(
      await screen.findByRole('button', { name: L('archive', { name: 'Loja Dois' }) }),
    );
    expect(await screen.findAllByRole('button', { name: L('undo') })).toHaveLength(2);
    expect(await screen.findByText(L('loadFailed'))).toBeInTheDocument();
    expect(screen.getByLabelText(L('name'))).toBeInTheDocument();
  });

  it('focuses "Mudar o nome" after Desfazer', async () => {
    await setup(fakeStores([UM]));
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole('button', { name: L('archive', { name: 'Loja Um' }) }),
    );
    await user.click(await screen.findByRole('button', { name: L('undo') }));
    const rename = await screen.findByRole('button', {
      name: new RegExp(`${L('rename')} Loja Um`),
    });
    await waitFor(() => {
      expect(rename).toHaveFocus();
    });
  });

  it('returns focus to the archive button when archiving fails', async () => {
    const api = fakeStores([UM]);
    vi.mocked(api.archive).mockResolvedValueOnce({
      ok: false,
      error: { status: 500, code: 'X' },
    });
    await setup(api);
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole('button', { name: L('archive', { name: 'Loja Um' }) }),
    );
    await waitFor(() => {
      expect(screen.getByRole('button', { name: L('archive', { name: 'Loja Um' }) })).toHaveFocus();
    });
  });

  it('tells the user when the name already exists or an archived store came back', async () => {
    const api = fakeStores([UM]);
    await setup(api);
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText(L('name')), 'loja um');
    await user.click(screen.getByRole('button', { name: L('add') }));
    expect(await screen.findByText(L('nameTaken'))).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: L('archive', { name: 'Loja Um' }) }));
    await user.click(await screen.findByRole('button', { name: L('undo') }));
    await screen.findByRole('heading', { name: 'Loja Um' });
    await user.click(screen.getByRole('button', { name: L('archive', { name: 'Loja Um' }) }));
    await screen.findByRole('button', { name: L('undo') });
    await user.clear(screen.getByLabelText(L('name')));
    await user.type(screen.getByLabelText(L('name')), 'Loja Um');
    await user.click(screen.getByRole('button', { name: L('add') }));
    expect(await screen.findByText(L('restored', { name: 'Loja Um' }))).toBeInTheDocument();
  });

  it('offline: notice shown and controls do nothing', async () => {
    const api = fakeStores([UM]);
    await setup(api, true);
    expect(await screen.findByText(L('needsConnection'))).toBeInTheDocument();
    expect(screen.getByLabelText(L('name'))).toBeDisabled();
    const archive = screen.getByRole('button', { name: L('archive', { name: 'Loja Um' }) });
    expect(archive).toHaveAttribute('aria-disabled', 'true');
    await userEvent.setup().click(archive);
    expect(api.archive).not.toHaveBeenCalled();
  });

  it('links each store to its prices screen', async () => {
    await setup(fakeStores([UM]));
    const link = await screen.findByRole('link', { name: new RegExp(L('viewPrices')) });
    expect(link).toHaveAttribute('href', `/compras/lojas/${UM.id}`);
  });
});
