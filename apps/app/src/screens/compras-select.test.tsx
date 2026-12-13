import { QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { t } from '@/i18n';
import { createQueryClient } from '@/lib/query-client';
import { createAppRouter } from '@/router';
import type { ProductsApi } from '@/shopping/api';
import type { ListWeek, ShoppingApi, ShoppingBody } from '@/shopping/list-api';
import { FAKE_ME, fakeAuth } from '@/test/fake-auth';
import { NEXT_START, THIS_START, fakeShopping, itemBody, shoppingBody } from '@/test/fake-shopping';

// The product index and combobox are lazy chunks: a cold first load can exceed the 5 s default.
vi.setConfig({ testTimeout: 30_000 });

afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
});

const s = (k: string, v?: Record<string, string | number>) =>
  t(`screens.shopping.${k}` as Parameters<typeof t>[0], v);

const week = (start: string, patch: Partial<ListWeek> = {}): ListWeek => ({
  start,
  status: 'none',
  list: null,
  ...patch,
});
const LIST = { rev: 1, generatedAt: '2025-12-08T10:00:00Z', weekChanged: false };

async function setup(body: ShoppingBody, over: Partial<ShoppingApi> = {}) {
  const fake = fakeShopping(body);
  const api: ShoppingApi = { get: fake.get, ops: fake.ops, generate: fake.generate, ...over };
  const products: ProductsApi = {
    list: vi.fn(() => Promise.resolve([])),
    create: vi.fn(),
    setRecurring: vi.fn(),
  };
  const queryClient = createQueryClient();
  queryClient.setDefaultOptions({ queries: { staleTime: 30_000, retry: false } });
  const history = createMemoryHistory({ initialEntries: ['/compras'] });
  const router = createAppRouter({
    history,
    queryClient,
    auth: fakeAuth(FAKE_ME),
    shopping: api,
    products,
  });
  await router.load();
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { ...fake, api, view, queryClient };
}

const withList = (items: ShoppingBody['items'], recipes: Record<string, string> = {}) =>
  shoppingBody({
    weeks: [week(THIS_START, { status: 'aprovada', list: LIST }), week(NEXT_START)],
    items,
    recipes,
  });

describe('Compras select, cart, undo (042e)', () => {
  const three = () =>
    withList([
      itemBody('a', { name: 'Arroz' }),
      itemBody('b', { name: 'Massa' }),
      itemBody('c', { name: 'Leite', aisle: 'dairy', checked: true }),
    ]);

  it('"Selecionar" turns rows into selection boxes and one action sends one request', async () => {
    const user = userEvent.setup();
    const { ops } = await setup(three());
    await user.click(await screen.findByRole('button', { name: s('select') }));
    await user.click(screen.getByRole('checkbox', { name: s('selectItem', { name: 'Arroz' }) }));
    await user.click(screen.getByRole('checkbox', { name: s('selectItem', { name: 'Massa' }) }));
    expect(screen.getByText(s('selected.other', { n: 2 }))).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: s('markAtHome') }));
    await waitFor(() => {
      expect(ops).toHaveBeenCalledTimes(1);
    });
    expect(ops.mock.calls[0]?.[0]).toMatchObject([
      { op: 'atHome', id: 'a', value: true },
      { op: 'atHome', id: 'b', value: true },
    ]);
    expect(screen.queryByRole('group', { name: s('actionBar') })).toBeNull();
    expect(screen.getByText(s('atHome.other', { n: 2 }))).toBeInTheDocument();
    expect(screen.getByText(s('movedAtHome.other', { n: 2 }))).toBeInTheDocument();
  });

  it('"Desfazer" takes focus and re-sends the inverse ops on the same ids', async () => {
    const user = userEvent.setup();
    const { ops } = await setup(three());
    await user.click(await screen.findByRole('button', { name: s('select') }));
    await user.click(screen.getByRole('checkbox', { name: s('selectItem', { name: 'Arroz' }) }));
    await user.click(screen.getByRole('button', { name: s('delete') }));
    expect(screen.getByText(s('deleted.one', { name: 'Arroz' }))).toBeInTheDocument();
    const undo = screen.getByRole('button', { name: t('screens.routine.undo') });
    await waitFor(() => {
      expect(undo).toHaveFocus();
    });
    await waitFor(() => {
      expect(screen.queryByRole('checkbox', { name: /Arroz/ })).toBeNull();
    });
    await user.click(undo);
    await waitFor(() => {
      expect(ops).toHaveBeenCalledTimes(2);
    });
    const [first, second] = ops.mock.calls.map((c) => c[0][0]);
    expect(first).toMatchObject({ op: 'remove', id: 'a', value: true });
    expect(second).toMatchObject({ op: 'remove', id: 'a', value: false });
    expect((second?.at ?? 0) > (first?.at ?? 0)).toBe(true);
    expect(await screen.findByRole('checkbox', { name: /Arroz/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: t('screens.routine.undo') })).toBeNull();
  });

  it('"Cancelar" leaves selection without sending anything', async () => {
    const user = userEvent.setup();
    const { ops } = await setup(three());
    await user.click(await screen.findByRole('button', { name: s('select') }));
    await user.click(screen.getByRole('checkbox', { name: s('selectItem', { name: 'Arroz' }) }));
    await user.click(screen.getByRole('button', { name: s('cancel') }));
    expect(ops).not.toHaveBeenCalled();
    expect(screen.getByRole('checkbox', { name: /Arroz/ })).not.toBeChecked();
  });

  it('actions need a selection', async () => {
    const user = userEvent.setup();
    const { ops } = await setup(three());
    await user.click(await screen.findByRole('button', { name: s('select') }));
    await user.click(screen.getByRole('button', { name: s('delete') }));
    expect(ops).not.toHaveBeenCalled();
  });

  it('"Limpar carrinho" removes every checked item at once and can be undone', async () => {
    const user = userEvent.setup();
    const { ops } = await setup(
      withList([
        itemBody('a', { name: 'Arroz', checked: true }),
        itemBody('b', { name: 'Massa', checked: true }),
        itemBody('c', { name: 'Leite' }),
      ]),
    );
    await user.click(await screen.findByRole('button', { name: s('clearCart') }));
    await waitFor(() => {
      expect(ops).toHaveBeenCalledTimes(1);
    });
    expect(ops.mock.calls[0]?.[0]).toMatchObject([
      { op: 'remove', id: 'a', value: true },
      { op: 'remove', id: 'b', value: true },
    ]);
    expect(screen.getByText(s('cartCleared'))).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: /Arroz/ })).toBeNull();
    await user.click(screen.getByRole('button', { name: t('screens.routine.undo') }));
    expect(await screen.findByRole('checkbox', { name: /Arroz/ })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: /Massa/ })).toBeChecked();
  });

  it('a row in "Já temos em casa" goes back to the list, and that can be undone', async () => {
    const user = userEvent.setup();
    const { ops } = await setup(withList([itemBody('a', { name: 'Azeite', atHome: true })]));
    await user.click(await screen.findByText(s('atHome.one')));
    await user.click(screen.getByRole('button', { name: s('backToList', { name: 'Azeite' }) }));
    await waitFor(() => {
      expect(ops).toHaveBeenCalledTimes(1);
    });
    expect(ops.mock.calls[0]?.[0]).toMatchObject([{ op: 'atHome', id: 'a', value: false }]);
    expect(await screen.findByRole('checkbox', { name: /Azeite/ })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: t('screens.routine.undo') }));
    await waitFor(() => {
      expect(ops).toHaveBeenCalledTimes(2);
    });
    expect(ops.mock.calls[1]?.[0]).toMatchObject([{ op: 'atHome', id: 'a', value: true }]);
  });

  it('works by keyboard alone', async () => {
    const user = userEvent.setup();
    const { ops } = await setup(three());
    const select = await screen.findByRole('button', { name: s('select') });
    select.focus();
    await user.keyboard('{Enter}');
    screen.getByRole('checkbox', { name: s('selectItem', { name: 'Massa' }) }).focus();
    await user.keyboard(' ');
    screen.getByRole('button', { name: s('markAtHome') }).focus();
    await user.keyboard('{Enter}');
    await waitFor(() => {
      expect(ops).toHaveBeenCalledTimes(1);
    });
    const undo = screen.getByRole('button', { name: t('screens.routine.undo') });
    expect(undo).toHaveFocus();
    await user.keyboard('{Enter}');
    await waitFor(() => {
      expect(ops).toHaveBeenCalledTimes(2);
    });
  });

  it('tabs through select mode in order: Selecionar, rows, action bar', async () => {
    const user = userEvent.setup();
    await setup(three());
    const select = await screen.findByRole('button', { name: s('select') });
    await user.click(select);
    const seen: string[] = [];
    // Focus lands on the first row on entering, so it is the first stop.
    for (let i = 0; i < 25; i++) {
      if (i > 0) await user.tab();
      const el = document.activeElement;
      seen.push(el?.getAttribute('aria-label') ?? el?.textContent ?? '');
    }
    const at = (name: string) => seen.findIndex((n) => n.includes(name));
    expect(at('Arroz')).toBeGreaterThanOrEqual(0);
    expect(at(s('markAtHome'))).toBeGreaterThan(at('Arroz'));
    expect(at(s('markAtHome'))).toBeGreaterThan(at('Massa'));
    expect(at(s('delete'))).toBeGreaterThan(at(s('markAtHome')));
    expect(at(s('cancel'))).toBeGreaterThan(at(s('delete')));
  });

  it('a selected row removed by a poll is dropped from the count and the action', async () => {
    const user = userEvent.setup();
    const { ops, state, queryClient } = await setup(three());
    await user.click(await screen.findByRole('button', { name: s('select') }));
    await user.click(screen.getByRole('checkbox', { name: s('selectItem', { name: 'Arroz' }) }));
    await user.click(screen.getByRole('checkbox', { name: s('selectItem', { name: 'Massa' }) }));
    expect(screen.getByText(s('selected.other', { n: 2 }))).toBeInTheDocument();
    state.items = state.items.map((i) => (i.id === 'a' ? { ...i, removed: true } : i));
    await queryClient.invalidateQueries({ queryKey: ['shopping'] });
    expect(await screen.findByText(s('selected.one'))).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: s('markAtHome') }));
    await waitFor(() => {
      expect(ops).toHaveBeenCalledTimes(1);
    });
    expect(ops.mock.calls[0]?.[0]).toMatchObject([{ op: 'atHome', id: 'b', value: true }]);
  });

  it('moves focus to the first row checkbox and back to Selecionar on cancel', async () => {
    const user = userEvent.setup();
    await setup(three());
    await user.click(await screen.findByRole('button', { name: s('select') }));
    expect(document.activeElement).toBe(screen.getAllByRole('checkbox')[0]);
    await user.click(screen.getByRole('button', { name: s('cancel') }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: s('select') }));
  });

  it('has no axe violations in selection mode', async () => {
    const user = userEvent.setup();
    const { view } = await setup(three());
    await user.click(await screen.findByRole('button', { name: s('select') }));
    await user.click(screen.getByRole('checkbox', { name: s('selectItem', { name: 'Arroz' }) }));
    const res = await axe.run(view.container, { rules: { 'color-contrast': { enabled: false } } });
    expect(res.violations).toEqual([]);
  });
});
