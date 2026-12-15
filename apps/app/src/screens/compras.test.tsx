import { QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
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
  return { ...fake, api, view };
}

const withList = (items: ShoppingBody['items'], recipes: Record<string, string> = {}) =>
  shoppingBody({
    weeks: [week(THIS_START, { status: 'aprovada', list: LIST }), week(NEXT_START)],
    items,
    recipes,
  });

describe('Compras (042d)', () => {
  it('shows aisles in order, "Verificar em casa", the cart and a collapsed "Já temos em casa"', async () => {
    await setup(
      withList(
        [
          itemBody('a', { name: 'Arroz', aisle: 'dryGoods', packs: [{ size: 500, count: 2 }] }),
          itemBody('b', { name: 'Maçã', aisle: 'produce', qty: 300, cooked: false }),
          itemBody('c', { name: 'Sal', aisle: 'dryGoods', qty: null, check: true }),
          itemBody('d', { name: 'Leite', aisle: 'dairy', checked: true }),
          itemBody('e', { name: 'Azeite', aisle: 'dryGoods', atHome: true }),
        ],
        {},
      ),
    );
    const headings = await screen.findAllByRole('heading', { level: 2 });
    const names = headings.map((h) => h.textContent);
    expect(names.indexOf('Frutas e legumes')).toBeLessThan(names.indexOf('Mercearia'));
    expect(names).toContain(s('toCheck'));
    expect(names).toContain(s('cart'));
    expect(screen.getByText(s('atHome.one'))).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /Arroz.*2 × 500 g/ })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /Leite/ })).toBeChecked();
    const details = screen.getByText(s('atHome.one')).closest('details');
    expect(details).not.toHaveAttribute('open');
  });

  it('badges: recipe, recipe and more, meals, recurring, added', async () => {
    await setup(
      withList(
        [
          itemBody('a', { name: 'Arroz', uses: ['r1'] }),
          itemBody('b', { name: 'Cebola', uses: ['r1', 'r2', 'r3'] }),
          itemBody('c', { name: 'Tomate', uses: [], origins: ['meal'] }),
          itemBody('d', { name: 'Leite', start: THIS_START, origins: ['recurring'] }),
          itemBody('e', { name: 'Detergente', start: null, qty: null, origins: ['manual'] }),
        ],
        { r1: 'Sopa teste', r2: 'Guisado teste', r3: 'Salada teste' },
      ),
    );
    expect(await screen.findByText(s('forRecipe', { recipe: 'Sopa teste' }))).toBeInTheDocument();
    expect(screen.getByText(s('forRecipeMore', { recipe: 'Sopa teste', n: 2 }))).toBeVisible();
    expect(screen.getByText(s('fromMeals'))).toBeVisible();
    expect(screen.getByText(s('recurringBadge'))).toBeVisible();
    expect(screen.getByText(s('manual'))).toBeVisible();
  });

  it('opens on next week when it is approved, else this week; the switch changes the week', async () => {
    const user = userEvent.setup();
    await setup(
      shoppingBody({
        weeks: [week(THIS_START), week(NEXT_START, { status: 'aprovada' })],
        items: [
          itemBody('a', { name: 'Arroz', start: THIS_START }),
          itemBody('b', { name: 'Massa', start: NEXT_START }),
          itemBody('m', { name: 'Detergente', start: null, qty: null, origins: ['manual'] }),
        ],
      }),
    );
    expect(await screen.findByRole('checkbox', { name: /Massa/ })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /Detergente/ })).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: /Arroz/ })).toBeNull();
    await user.click(screen.getByRole('button', { name: t('screens.week.thisWeek') }));
    expect(screen.getByRole('checkbox', { name: /Arroz/ })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /Detergente/ })).toBeInTheDocument();
  });

  it('checking a row is shown at once, sent as a check op, and keeps the strikethrough', async () => {
    const user = userEvent.setup();
    const { ops } = await setup(withList([itemBody('a', { name: 'Arroz' })]));
    await user.click(await screen.findByRole('checkbox', { name: /Arroz/ }));
    expect(screen.getByRole('checkbox', { name: /Arroz/ })).toBeChecked();
    await waitFor(() => {
      expect(ops).toHaveBeenCalledTimes(1);
    });
    expect(ops.mock.calls[0]?.[0]).toMatchObject([{ op: 'check', id: 'a', value: true }]);
    const cart = screen.getByRole('heading', { name: s('cart') }).closest<HTMLElement>('section');
    expect(within(cart ?? document.body).getByText(/Arroz/)).toHaveClass('line-through');
  });

  it('keeps ops in order with one request in flight', async () => {
    const user = userEvent.setup();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const fake = fakeShopping(
      withList([itemBody('a', { name: 'Arroz' }), itemBody('b', { name: 'Massa' })]),
    );
    let inFlight = 0;
    let max = 0;
    const ops: ShoppingApi['ops'] = async (list) => {
      inFlight++;
      max = Math.max(max, inFlight);
      await gate;
      const res = await fake.ops(list);
      inFlight--;
      return res;
    };
    await setup(withList([itemBody('a', { name: 'Arroz' }), itemBody('b', { name: 'Massa' })]), {
      ops,
      get: fake.get,
    });
    await user.click(await screen.findByRole('checkbox', { name: /Arroz/ }));
    await user.click(screen.getByRole('checkbox', { name: /Massa/ }));
    release();
    await waitFor(() => {
      expect(fake.ops).toHaveBeenCalledTimes(2);
    });
    expect(max).toBe(1);
  });

  it('QuickAdd adds a known product as an add op with a client id and shows it as "Adicionado"', async () => {
    const user = userEvent.setup();
    const { ops } = await setup(withList([]));
    const input = await screen.findByRole('combobox', { name: s('addLabel') }, { timeout: 15_000 });
    await user.type(input, 'Leite meio');
    await user.click(await screen.findByRole('option', { name: /Leite meio-gordo/ }));
    await waitFor(() => {
      expect(ops).toHaveBeenCalled();
    });
    expect(ops.mock.calls[0]?.[0]).toMatchObject([{ op: 'add', key: 'food:leite-meio-gordo' }]);
    expect(await screen.findByText(s('added', { name: 'Leite meio-gordo' }))).toBeInTheDocument();
    expect(await screen.findByRole('checkbox', { name: /Leite meio-gordo/ })).toBeInTheDocument();
  });

  it('primary action per state, and "Ir para Semana" when there is no week', async () => {
    const approved = shoppingBody({
      weeks: [week(THIS_START, { status: 'aprovada' }), week(NEXT_START)],
    });
    const { generate, view } = await setup(approved);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: s('makeList') }));
    expect(generate).toHaveBeenCalledWith(THIS_START, null);
    view.unmount();
    cleanup();

    await setup(
      shoppingBody({ weeks: [week(THIS_START, { status: 'proposta' }), week(NEXT_START)] }),
    );
    expect(await screen.findByRole('button', { name: s('makeListAnyway') })).toBeInTheDocument();
    expect(screen.getByText(s('notApprovedHint'))).toBeInTheDocument();
    cleanup();

    await setup(shoppingBody());
    expect(await screen.findByRole('link', { name: s('goToWeek') })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: s('makeListAnyway') })).toBeInTheDocument();
    expect(screen.getByText(s('noWeekHint'))).toBeInTheDocument();
  });

  it('generate shows the list, and a stale answer shows the stale notice', async () => {
    const user = userEvent.setup();
    const body = shoppingBody({
      weeks: [week(THIS_START, { status: 'aprovada' }), week(NEXT_START)],
    });
    const made = withList([itemBody('a', { name: 'Arroz' })]);
    const generate = vi.fn<ShoppingApi['generate']>(() =>
      Promise.resolve({ ok: true, body: made }),
    );
    await setup(body, { generate });
    await user.click(await screen.findByRole('button', { name: s('makeList') }));
    expect(await screen.findByRole('checkbox', { name: /Arroz/ })).toBeInTheDocument();
    cleanup();

    const stale = vi.fn<ShoppingApi['generate']>(() =>
      Promise.resolve({ ok: false, error: { status: 409, code: 'LIST_STALE' } }),
    );
    await setup(body, { generate: stale });
    await user.click(await screen.findByRole('button', { name: s('makeList') }));
    expect(await screen.findByText(s('stale'))).toBeInTheDocument();
  });

  it('"Atualizar lista" regenerates with the list revision when the week changed', async () => {
    const user = userEvent.setup();
    const body = shoppingBody({
      weeks: [
        week(THIS_START, { status: 'aprovada', list: { ...LIST, rev: 4, weekChanged: true } }),
        week(NEXT_START),
      ],
      items: [itemBody('a')],
    });
    const { generate } = await setup(body);
    expect(await screen.findByText(s('weekChanged'))).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: s('refreshList') }));
    expect(generate).toHaveBeenCalledWith(THIS_START, 4);
  });

  it('offline "Fazer lista" asks for a connection', async () => {
    const user = userEvent.setup();
    const { generate } = await setup(
      shoppingBody({ weeks: [week(THIS_START, { status: 'aprovada' }), week(NEXT_START)] }),
    );
    const button = await screen.findByRole('button', { name: s('makeList') });
    onlineManager.setOnline(false);
    await user.click(button);
    expect(await screen.findByText(s('needsConnection'))).toBeInTheDocument();
    expect(generate).not.toHaveBeenCalled();
  });

  it('"Voltar a pôr" puts an at-home item back on the list', async () => {
    const user = userEvent.setup();
    const { ops } = await setup(withList([itemBody('e', { name: 'Azeite', atHome: true })]));
    await user.click(await screen.findByText(s('atHome.one')));
    await user.click(screen.getByRole('button', { name: s('backToList', { name: 'Azeite' }) }));
    await waitFor(() => {
      expect(ops).toHaveBeenCalled();
    });
    expect(ops.mock.calls[0]?.[0]).toMatchObject([{ op: 'atHome', id: 'e', value: false }]);
    expect(await screen.findByRole('checkbox', { name: /Azeite/ })).toBeInTheDocument();
  });

  it('has a link to the recurring items and shows the empty state', async () => {
    await setup(withList([]));
    expect(await screen.findByText(s('emptyTitle'))).toBeInTheDocument();
    expect(screen.getByRole('link', { name: t('screens.shopping.recurring.link') })).toBeVisible();
    expect(screen.getByRole('link', { name: t('screens.shopping.stores.link') })).toHaveAttribute(
      'href',
      '/compras/lojas',
    );
  });

  it('a rejected load shows the error state and "Tentar de novo" loads again', async () => {
    const user = userEvent.setup();
    const ok = withList([itemBody('a', { name: 'Arroz' })]);
    const get = vi
      .fn<ShoppingApi['get']>()
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValue(ok);
    await setup(ok, { get });
    await user.click(await screen.findByRole('button', { name: t('states.error.retry') }));
    expect(await screen.findByRole('checkbox', { name: /Arroz/ })).toBeInTheDocument();
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('shows the loading skeleton only after 300 ms', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await setup(withList([]), { get: () => new Promise(() => undefined) });
      expect(screen.queryByText(t('states.loading'))).toBeNull();
      await act(() => vi.advanceTimersByTimeAsync(350));
      expect(screen.getByText(t('states.loading'))).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('polls every 3 s, and a poll during a write does not undo the tick', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
      const body = withList([itemBody('a', { name: 'Arroz' })]);
      let release: () => void = () => undefined;
      const gate = new Promise<void>((r) => {
        release = r;
      });
      const fake = fakeShopping(body);
      const ops: ShoppingApi['ops'] = async (list) => {
        await gate;
        return fake.ops(list);
      };
      await setup(body, { get: fake.get, ops });
      await screen.findByRole('checkbox', { name: /Arroz/ });
      const before = fake.get.mock.calls.length;
      await act(() => vi.advanceTimersByTimeAsync(3_100));
      expect(fake.get.mock.calls.length).toBeGreaterThan(before);
      await user.click(screen.getByRole('checkbox', { name: /Arroz/ }));
      const during = fake.get.mock.calls.length;
      await act(() => vi.advanceTimersByTimeAsync(9_000));
      expect(fake.get.mock.calls.length).toBe(during);
      expect(screen.getByRole('checkbox', { name: /Arroz/ })).toBeChecked();
      release();
      await act(() => vi.advanceTimersByTimeAsync(100));
      expect(screen.getByRole('checkbox', { name: /Arroz/ })).toBeChecked();
    } finally {
      vi.useRealTimers();
    }
  });

  it('announces the changed-week notice once, even after a refetch', async () => {
    const body = shoppingBody({
      weeks: [
        week(THIS_START, { status: 'aprovada', list: { ...LIST, rev: 4, weekChanged: true } }),
        week(NEXT_START),
      ],
      items: [itemBody('a')],
    });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { get } = await setup(body);
      expect(await screen.findAllByText(s('weekChanged'))).toHaveLength(1);
      const before = get.mock.calls.length;
      await act(() => vi.advanceTimersByTimeAsync(3_100));
      expect(get.mock.calls.length).toBeGreaterThan(before);
      expect(screen.getAllByText(s('weekChanged'))).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the week the shopper is on when a poll makes next week the default', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const first = shoppingBody({
        weeks: [
          week(THIS_START, { status: 'aprovada', list: LIST }),
          week(NEXT_START, { status: 'proposta' }),
        ],
        items: [itemBody('a', { name: 'Arroz' })],
      });
      const later = shoppingBody({
        weeks: [
          week(THIS_START, { status: 'aprovada', list: LIST }),
          week(NEXT_START, { status: 'aprovada', list: LIST }),
        ],
        items: [
          itemBody('a', { name: 'Arroz' }),
          itemBody('n', { name: 'Massa', start: NEXT_START }),
        ],
      });
      const fake = fakeShopping(first);
      let n = 0;
      const get: ShoppingApi['get'] = () => Promise.resolve(++n === 1 ? first : later);
      await setup(first, { get, ops: fake.ops });
      await screen.findByRole('checkbox', { name: /Arroz/ });
      await act(() => vi.advanceTimersByTimeAsync(3_100));
      expect(n).toBeGreaterThan(1);
      expect(screen.getByRole('checkbox', { name: /Arroz/ })).toBeInTheDocument();
      expect(screen.queryByRole('checkbox', { name: /Massa/ })).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('has no axe violations', async () => {
    const { view } = await setup(
      withList([itemBody('a', { name: 'Arroz', uses: ['r1'] }), itemBody('b', { checked: true })], {
        r1: 'Sopa teste',
      }),
    );
    await screen.findByRole('checkbox', { name: /Arroz/ });
    const res = await axe.run(view.container, { rules: { 'color-contrast': { enabled: false } } });
    expect(res.violations).toEqual([]);
  });
});
