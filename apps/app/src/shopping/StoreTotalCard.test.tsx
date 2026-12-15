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
import type { Estimate } from '@/shopping/estimate-api';
import type { ShoppingBody } from '@/shopping/list-api';
import { estimateBody, fakeEstimate } from '@/test/fake-estimate';
import { FAKE_ME, fakeAuth } from '@/test/fake-auth';
import { THIS_START, fakeShopping, itemBody, shoppingBody } from '@/test/fake-shopping';
import { fakeStores } from '@/test/fake-stores';

vi.setConfig({ testTimeout: 30_000 });

afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
});

const e = (k: string, v?: Record<string, string | number>) =>
  t(`screens.shopping.estimate.${k}` as Parameters<typeof t>[0], v);
const b = (k: string, v?: Record<string, string | number>) =>
  t(`screens.shopping.budget.${k}` as Parameters<typeof t>[0], v);

const LIST = { rev: 1, generatedAt: '2025-12-08T10:00:00Z', weekChanged: false };
const body = (items: ShoppingBody['items']) =>
  shoppingBody({
    weeks: [
      { start: THIS_START, status: 'aprovada', list: LIST },
      { start: '2025-12-15', status: 'none', list: null },
    ],
    items,
  });
const ITEMS = [
  itemBody('i1', { name: 'Arroz' }),
  itemBody('i2', { name: 'Leite', aisle: 'dairy' }),
];
const STORES = [
  { id: 's1', name: 'Loja Um' },
  { id: 's2', name: 'Loja Dois' },
];

type Get = () => Promise<Estimate>;

async function setup(
  est: Estimate | Get,
  opts: { items?: ShoppingBody['items']; stores?: typeof STORES } = {},
) {
  const shopping = fakeShopping(body(opts.items ?? ITEMS));
  const fe = fakeEstimate(est);
  const products: ProductsApi = {
    list: vi.fn(() => Promise.resolve([])),
    create: vi.fn(),
    setRecurring: vi.fn(),
  };
  const queryClient = createQueryClient();
  queryClient.setDefaultOptions({ queries: { staleTime: 30_000, retry: false } });
  const router = createAppRouter({
    history: createMemoryHistory({ initialEntries: ['/compras'] }),
    queryClient,
    auth: fakeAuth(FAKE_ME),
    shopping: { get: shopping.get, ops: shopping.ops, generate: shopping.generate },
    products,
    stores: fakeStores(opts.stores ?? STORES),
    estimate: fe.api,
  });
  await router.load();
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { ...fe, shopping, view };
}

describe('StoreTotalCard (064c)', () => {
  it('shows the reference line, verdict and the details with per-store rows', async () => {
    const user = userEvent.setup();
    await setup(estimateBody({ settings: { budgetCents: null, mainStoreId: 's1' } }));
    // The first test loads the lazy chunk cold.
    const heading = await screen.findByRole(
      'heading',
      { level: 2, name: e('title') },
      { timeout: 15_000 },
    );
    const card = heading.closest('section') ?? document.body;
    expect(within(card).getByText(/Loja Dois: ≈ 15–19 €/)).toBeVisible();
    expect(
      within(card).getByText(e('cheapest', { store: 'Loja Dois', range: '≈ 3–4 €' })),
    ).toBeVisible();
    expect(within(card).getByText(e('disclaimer'))).toBeVisible();
    await user.click(within(card).getByText(e('details')));
    expect(within(card).getByText(e('main'))).toBeVisible();
    expect(within(card).getByText(e('cheaper'))).toBeVisible();
    expect(within(card).getByText('Loja Um', { selector: 'span' })).toBeVisible();
    const link = within(card).getByRole('link', { name: e('addPricesIn', { store: 'Loja Um' }) });
    expect(link).toHaveAttribute('href', '/compras/lojas/s1');
    expect(within(card).getByText(/Sal/)).toBeInTheDocument();
    expect(within(card).getByRole('link', { name: e('addPrices') })).toHaveAttribute(
      'href',
      '/compras/lojas/s2',
    );
  });

  it('sits between the status region and the quick add', async () => {
    await setup(estimateBody());
    const heading = await screen.findByRole('heading', { level: 2, name: e('title') });
    const quick = screen.getByLabelText(t('screens.shopping.addLabel'));
    expect(heading.compareDocumentPosition(quick) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('main store with the cheapest verdict: badge only, no mainAll line', async () => {
    const user = userEvent.setup();
    await setup(estimateBody({ settings: { budgetCents: null, mainStoreId: 's1' } }));
    await user.click(await screen.findByText(e('details')));
    expect(screen.getAllByText(e('main'))).toHaveLength(1);
    expect(screen.queryByText(e('mainAll', { store: 'Loja Um' }))).toBeNull();
  });

  it('similar verdict with the main store among them: says everything can be done there', async () => {
    const user = userEvent.setup();
    await setup(
      estimateBody({
        settings: { budgetCents: null, mainStoreId: 's1' },
        verdict: { kind: 'similar', storeIds: ['s1', 's2'] },
      }),
    );
    expect(await screen.findByText(e('mainAll', { store: 'Loja Um' }))).toBeVisible();
    await user.click(screen.getByText(e('details')));
    expect(screen.getByText(e('main'))).toBeVisible();
    expect(screen.queryByText(e('cheaper'))).toBeNull();
  });

  it('similar verdict without a main store lists the stores', async () => {
    await setup(estimateBody({ verdict: { kind: 'similar', storeIds: ['s1', 's2'] } }));
    expect(await screen.findByText(/^Preços semelhantes: Loja Um.*Loja Dois\.$/)).toBeVisible();
    expect(screen.queryByText(/Podem fazer tudo/)).toBeNull();
  });

  it('oneStore verdict names the only store with prices', async () => {
    await setup(estimateBody({ verdict: { kind: 'unknown', reason: 'oneStore' } }));
    expect(await screen.findByText(e('oneStore', { store: 'Loja Dois' }))).toBeVisible();
  });

  it('lowCoverage verdict says stores cannot be compared yet', async () => {
    await setup(estimateBody({ verdict: { kind: 'unknown', reason: 'lowCoverage' } }));
    expect(await screen.findByText(e('noCompare'))).toBeVisible();
  });

  it('links each store with missing prices to its page, by name', async () => {
    const user = userEvent.setup();
    await setup(estimateBody());
    await user.click(await screen.findByText(e('details')));
    expect(
      screen.getByRole('link', { name: e('addPricesIn', { store: 'Loja Um' }) }),
    ).toHaveAttribute('href', '/compras/lojas/s1');
    expect(
      screen.getByRole('link', { name: e('addPricesIn', { store: 'Loja Dois' }) }),
    ).toHaveAttribute('href', '/compras/lojas/s2');
  });

  it('shows no per-store add-prices link for a store with nothing missing', async () => {
    const user = userEvent.setup();
    const base = estimateBody();
    await setup(
      estimateBody({
        stores: base.stores.map((s) => (s.id === 's1' ? { ...s, missing: 0 } : s)),
      }),
    );
    await user.click(await screen.findByText(e('details')));
    expect(screen.queryByRole('link', { name: e('addPricesIn', { store: 'Loja Um' }) })).toBeNull();
    expect(
      screen.getByRole('link', { name: e('addPricesIn', { store: 'Loja Dois' }) }),
    ).toBeVisible();
  });

  it('noPrices with stores: explains and offers to add prices', async () => {
    const stores = estimateBody().stores.map((s) => ({
      ...s,
      eligible: false,
      priced: 0,
      missing: 4,
    }));
    await setup(
      estimateBody({
        stores,
        verdict: { kind: 'unknown', reason: 'noPrices' },
        reference: null,
        missing: ['i4'],
      }),
    );
    expect(await screen.findByText(e('noPrices'))).toBeVisible();
    expect(screen.getByText(e('noCompare'))).toBeVisible();
    const user = userEvent.setup();
    await user.click(screen.getByText(e('details')));
    expect(screen.getByText(e('noPriceAnywhere'))).toBeVisible();
    expect(screen.getAllByText(e('pricedOf', { priced: 0, total: 4 }))).toHaveLength(2);
    expect(screen.getByRole('link', { name: e('addPrices') })).toHaveAttribute(
      'href',
      '/compras/lojas',
    );
  });

  it('shows the split with its items', async () => {
    const user = userEvent.setup();
    await setup(
      estimateBody({
        split: {
          primary: 's2',
          secondary: 's1',
          moved: ['i1'],
          fills: ['i2'],
          saving: { low: 200, mid: 250, high: 300 },
        },
        names: { i1: 'Arroz', i2: 'Leite', i4: 'Sal' },
      }),
    );
    await user.click(await screen.findByText(e('details')));
    expect(
      screen.getByText(e('split.moved', { range: '≈ 2–3 €', store: 'Loja Um', items: 'Arroz' })),
    ).toBeVisible();
    expect(screen.getByText(e('split.only', { store: 'Loja Um', items: 'Leite' }))).toBeVisible();
    expect(screen.getByText(e('split.rest', { store: 'Loja Dois' }))).toBeVisible();
    expect(screen.getByText(e('split.twoStores'))).toBeVisible();
  });

  it('lists the first five missing names then "e mais n"', async () => {
    const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
    await setup(
      estimateBody({
        missing: ids,
        names: Object.fromEntries(ids.map((id) => [id, `Artigo ${id}`])),
      }),
    );
    const user = userEvent.setup();
    await user.click(await screen.findByText(e('details')));
    expect(screen.getByText(/Artigo e/)).toBeVisible();
    expect(screen.queryByText(/Artigo f/)).toBeNull();
    expect(screen.getByText(new RegExp(e('more', { n: 2 })))).toBeVisible();
  });

  it('is hidden when the list is empty or there is no store', async () => {
    const { get } = await setup(estimateBody(), { items: [] });
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByRole('heading', { name: e('title') })).toBeNull();
    expect(get).not.toHaveBeenCalled();
    cleanup();
    const second = await setup(estimateBody(), { stores: [] });
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByRole('heading', { name: e('title') })).toBeNull();
    expect(second.get).not.toHaveBeenCalled();
  });

  it('refetches on add and "já temos", not on a check-off', async () => {
    const user = userEvent.setup();
    const { get } = await setup(estimateBody());
    await screen.findByRole('heading', { level: 2, name: e('title') });
    expect(get).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('checkbox', { name: /Arroz/ }));
    await waitFor(() => {
      expect(screen.getByRole('checkbox', { name: /Arroz/ })).toBeChecked();
    });
    await new Promise((r) => setTimeout(r, 100));
    expect(get).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: t('screens.shopping.select') }));
    await user.click(screen.getByRole('checkbox', { name: /Leite/ }));
    await user.click(screen.getByRole('button', { name: t('screens.shopping.markAtHome') }));
    await waitFor(() => {
      expect(get).toHaveBeenCalledTimes(2);
    });
  });

  it('shows an inline error with retry when it fails without data', async () => {
    const user = userEvent.setup();
    let fail = true;
    const { get } = await setup(() =>
      fail ? Promise.reject(new Error('x')) : Promise.resolve(estimateBody()),
    );
    expect(await screen.findByText(e('failed'))).toBeVisible();
    // The list is never blocked.
    expect(screen.getByRole('checkbox', { name: /Arroz/ })).toBeVisible();
    fail = false;
    await user.click(screen.getByRole('button', { name: e('retry') }));
    expect(await screen.findByText(/Loja Dois: ≈/)).toBeVisible();
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('keeps the last estimate and says so when a refresh fails', async () => {
    const user = userEvent.setup();
    let fail = false;
    const { get } = await setup(() =>
      fail ? Promise.reject(new Error('x')) : Promise.resolve(estimateBody()),
    );
    await screen.findByText(/Loja Dois: ≈/);
    fail = true;
    await user.click(screen.getByRole('button', { name: t('screens.shopping.select') }));
    await user.click(screen.getByRole('checkbox', { name: /Leite/ }));
    await user.click(screen.getByRole('button', { name: t('screens.shopping.markAtHome') }));
    await waitFor(() => {
      expect(get).toHaveBeenCalledTimes(2);
    });
    expect(await screen.findByText(e('offline'))).toBeVisible();
    expect(screen.getByText(/Loja Dois: ≈/)).toBeVisible();
  });

  it('is hidden while selecting and returns after cancelling', async () => {
    const user = userEvent.setup();
    await setup(estimateBody());
    await screen.findByRole('heading', { level: 2, name: e('title') });
    await user.click(screen.getByRole('button', { name: t('screens.shopping.select') }));
    expect(screen.queryByRole('heading', { name: e('title') })).toBeNull();
    await user.click(screen.getByRole('button', { name: t('screens.shopping.cancel') }));
    expect(await screen.findByRole('heading', { level: 2, name: e('title') })).toBeVisible();
  });

  it('keeps the last estimate and shows the notice when offline', async () => {
    await setup(estimateBody());
    await screen.findByText(/Loja Dois: ≈/);
    expect(screen.queryByText(e('offline'))).toBeNull();
    act(() => {
      onlineManager.setOnline(false);
    });
    expect(await screen.findByText(e('offline'))).toBeVisible();
    expect(screen.getByText(/Loja Dois: ≈/)).toBeVisible();
  });

  it('has no axe violations', async () => {
    const { view } = await setup(
      estimateBody({
        settings: { budgetCents: 1000, mainStoreId: 's1' },
        budget: { status: 'over', over: { low: 500, mid: 700, high: 900 } },
      }),
    );
    await screen.findByRole('heading', { level: 2, name: e('title') });
    const res = await axe.run(view.container);
    expect(res.violations).toEqual([]);
  });
});

describe('BudgetBar (064c)', () => {
  const states = [
    ['over', { low: 500, mid: 700, high: 900 }, b('over', { range: '≈ 5–9 €' })],
    ['near', null, b('near')],
    ['withinSoFar', null, b('withinSoFar.one')],
    ['within', null, b('within')],
  ] as const;
  for (const [status, over, text] of states) {
    it(`${status}: the text states it, with one neutral look`, async () => {
      await setup(
        estimateBody({
          settings: { budgetCents: 2000, mainStoreId: null },
          budget: { status, over },
        }),
      );
      expect(await screen.findByText(b('label', { budget: '20 €' }))).toBeVisible();
      expect(screen.getByText(text)).toBeVisible();
      const card =
        screen.getByRole('heading', { name: e('title') }).closest('section') ?? document.body;
      expect(card.innerHTML).not.toMatch(/danger|warning|tomato|red-/);
      const bar = within(card).getByTestId('budget-bar');
      expect(bar).toHaveAttribute('aria-hidden', 'true');
    });
  }

  it('with no budget offers a link to set one', async () => {
    await setup(estimateBody());
    const link = await screen.findByRole('link', { name: b('set') });
    expect(link).toHaveAttribute('href', '/compras/lojas');
  });
});
