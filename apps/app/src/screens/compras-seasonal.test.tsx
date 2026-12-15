import { QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { t } from '@/i18n';
import { createQueryClient } from '@/lib/query-client';
import { createAppRouter } from '@/router';
import calendarJson from '../../../../content/seasonal/calendar.json';
import type { ProductsApi } from '@/shopping/api';
import type { ShoppingBody } from '@/shopping/list-api';
import { createSeasonalDismissStore, SEASONAL_DISMISS_KEY } from '@/shopping/seasonal';
import { FAKE_ME, fakeAuth } from '@/test/fake-auth';
import { NEXT_START, THIS_START, fakeShopping, itemBody, shoppingBody } from '@/test/fake-shopping';

// The product index is a lazy chunk: a cold first load can exceed the 5 s default.
vi.setConfig({ testTimeout: 30_000 });

beforeEach(() => {
  window.localStorage.clear();
  // Wednesday of the THIS_START week: the card only shows for the current or a future week.
  vi.useFakeTimers({ now: Date.parse('2025-12-10T12:00:00Z'), toFake: ['Date'] });
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
  onlineManager.setOnline(true);
});

const s = (k: string, v?: Record<string, string | number>) =>
  t(`screens.shopping.seasonal.${k}` as Parameters<typeof t>[0], v);

const LIST = { rev: 1, generatedAt: '2025-12-08T10:00:00Z', weekChanged: false };
const body = (): ShoppingBody =>
  shoppingBody({
    weeks: [
      { start: THIS_START, status: 'aprovada', list: LIST },
      { start: NEXT_START, status: 'none', list: null },
    ],
    items: [],
    recipes: {},
  });

async function setup(
  initial = body(),
  hang = false,
  list: ProductsApi['list'] = () => Promise.resolve([]),
) {
  const fake = fakeShopping(initial);
  // A hanging write keeps the add pending, so the overlay (not a refetch) decides the list.
  const ops = hang ? vi.fn(() => new Promise<never>(() => undefined)) : fake.ops;
  const products: ProductsApi = {
    list: vi.fn(list),
    create: vi.fn(),
    setRecurring: vi.fn(),
  };
  const queryClient = createQueryClient();
  queryClient.setDefaultOptions({ queries: { staleTime: 30_000, retry: false } });
  const router = createAppRouter({
    history: createMemoryHistory({ initialEntries: ['/compras'] }),
    queryClient,
    auth: fakeAuth(FAKE_ME),
    shopping: { get: fake.get, ops: ops, generate: fake.generate },
    products,
  });
  await router.load();
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { ...fake, ops, view };
}

const card = () => screen.findByRole('region', { name: s('title') }, { timeout: 15_000 });

describe('Compras seasonal card (047b)', () => {
  it('shows one card with the copy and both buttons, and axe is clean', async () => {
    const { view } = await setup();
    const c = await card();
    expect(within(c).getByText(/^Porque não experimentar .+ esta semana\?$/)).toBeTruthy();
    expect(within(c).getByText(s('why'))).toBeTruthy();
    const addBtn = within(c).getByRole('button', { name: /^Adicionar à lista: .+$/ });
    // label-content-name-mismatch (WCAG 2.5.3): the accessible name must contain the visible text.
    expect(addBtn.textContent).toBe(s('add'));
    expect(addBtn.getAttribute('aria-label')?.startsWith(s('add'))).toBe(true);
    expect(within(c).getByRole('button', { name: s('dismiss') })).toBeTruthy();
    expect(screen.getAllByRole('region', { name: s('title') })).toHaveLength(1);
    const r = await axe.run(view.container);
    expect(r.violations).toEqual([]);
  });

  it('adds one op for the key and then hides the card', async () => {
    const user = userEvent.setup();
    const { ops } = await setup(body(), true);
    const c = await card();
    await user.click(within(c).getByRole('button', { name: /^Adicionar à lista: .+$/ }));
    await waitFor(() => {
      expect(screen.queryByRole('region', { name: s('title') })).toBeNull();
    });
    await waitFor(() => {
      expect(ops).toHaveBeenCalled();
    });
    const sent = ops.mock.calls.flatMap((c) => [
      ...(c[0] as readonly { op: string; key?: string }[]),
    ]);
    const adds = sent.filter((o) => o.op === 'add');
    expect(adds).toHaveLength(1);
    expect(adds[0]?.key).toMatch(/^food:/);
    expect(screen.getByText(/^Na lista: /)).toBeTruthy();
  });

  it('"Agora não" hides it, stores the week and says so', async () => {
    const user = userEvent.setup();
    await setup();
    const c = await card();
    await user.click(within(c).getByRole('button', { name: s('dismiss') }));
    expect(screen.queryByRole('region', { name: s('title') })).toBeNull();
    expect(screen.getByText(s('dismissed'))).toBeTruthy();
    expect(JSON.parse(window.localStorage.getItem(SEASONAL_DISMISS_KEY) ?? '[]')).toEqual([
      THIS_START,
    ]);
  });

  it('stays hidden when the week was dismissed earlier, but next week still shows', async () => {
    window.localStorage.setItem(SEASONAL_DISMISS_KEY, JSON.stringify([THIS_START]));
    const user = userEvent.setup();
    await setup();
    await screen.findByText(t('screens.shopping.addLabel'));
    expect(screen.queryByRole('region', { name: s('title') })).toBeNull();
    await user.click(screen.getByRole('button', { name: t('screens.week.nextWeek') }));
    expect(await card()).toBeTruthy();
  });
});

describe('Compras seasonal card by week (047b AC5)', () => {
  it('shows no card for a week before the current one, and shows it for the current week', async () => {
    const user = userEvent.setup();
    await setup(
      shoppingBody({
        weeks: [
          { start: '2025-12-01', status: 'aprovada', list: LIST },
          { start: THIS_START, status: 'aprovada', list: LIST },
        ],
        items: [],
        recipes: {},
      }),
    );
    expect(await card()).toBeTruthy();
    await user.click(screen.getByRole('button', { name: t('screens.week.thisWeek') }));
    expect(screen.getByRole('button', { name: t('screens.week.thisWeek') }).ariaPressed).toBe(
      'true',
    );
    expect(screen.queryByRole('region', { name: s('title') })).toBeNull();
    await user.click(screen.getByRole('button', { name: t('screens.week.nextWeek') }));
    expect(await card()).toBeTruthy();
  });
});

describe('Compras seasonal card states and focus (047b)', () => {
  const addButton = (c: HTMLElement) =>
    within(c).getByRole('button', { name: /^Adicionar à lista: .+$/ });

  it('keeps keyboard order heading, Adicionar, Agora não', async () => {
    const user = userEvent.setup();
    await setup();
    const c = await card();
    const heading = within(c).getByRole('heading', { name: s('title') });
    expect(heading).toBeTruthy();
    const buttons = within(c).getAllByRole('button');
    expect(buttons.map((b) => b.textContent)).toEqual([s('add'), s('dismiss')]);
    addButton(c).focus();
    await user.tab();
    expect(document.activeElement).toBe(buttons[1]);
  });

  it('moves focus to the week group after Agora não on an empty list', async () => {
    const user = userEvent.setup();
    await setup();
    const c = await card();
    await user.click(within(c).getByRole('button', { name: s('dismiss') }));
    await waitFor(() => {
      expect(document.activeElement).toBe(
        screen.getByRole('group', { name: t('screens.week.pickWeek') }),
      );
    });
  });

  it('moves focus to the list heading after Agora não and after Adicionar on a populated list', async () => {
    const user = userEvent.setup();
    await setup(
      shoppingBody({
        weeks: [
          { start: THIS_START, status: 'aprovada', list: LIST },
          { start: NEXT_START, status: 'none', list: null },
        ],
        items: [itemBody('a1', { key: 'food:leite-meio-gordo', name: 'Leite meio-gordo' })],
        recipes: {},
      }),
    );
    const c = await card();
    await user.click(within(c).getByRole('button', { name: s('dismiss') }));
    await waitFor(() => {
      const el = document.activeElement;
      expect(el?.tagName).toBe('H2');
      expect(el?.closest('section')?.querySelector('input[type="checkbox"]')).toBeTruthy();
    });
    cleanup();
    window.localStorage.clear();
    await setup(
      shoppingBody({
        weeks: [
          { start: THIS_START, status: 'aprovada', list: LIST },
          { start: NEXT_START, status: 'none', list: null },
        ],
        items: [itemBody('a1', { key: 'food:leite-meio-gordo', name: 'Leite meio-gordo' })],
        recipes: {},
      }),
      true,
    );
    const c2 = await card();
    await user.click(addButton(c2));
    await waitFor(() => {
      expect(document.activeElement?.tagName).toBe('H2');
    });
  });

  it('shows no card in select mode, and it is gone from the DOM', async () => {
    const user = userEvent.setup();
    await setup(
      shoppingBody({
        weeks: [
          { start: THIS_START, status: 'aprovada', list: LIST },
          { start: NEXT_START, status: 'none', list: null },
        ],
        items: [itemBody('a1', { key: 'food:leite-meio-gordo', name: 'Leite meio-gordo' })],
        recipes: {},
      }),
    );
    await card();
    await user.click(screen.getByRole('button', { name: t('screens.shopping.select') }));
    expect(screen.queryByRole('region', { name: s('title') })).toBeNull();
    expect(screen.queryByText(s('why'))).toBeNull();
  });

  it('shows no card while loading or when the list failed to load', async () => {
    const fake = fakeShopping(body());
    fake.get.mockImplementation(() => new Promise<never>(() => undefined));
    const queryClient = createQueryClient();
    queryClient.setDefaultOptions({ queries: { retry: false } });
    const router = createAppRouter({
      history: createMemoryHistory({ initialEntries: ['/compras'] }),
      queryClient,
      auth: fakeAuth(FAKE_ME),
      shopping: { get: fake.get, ops: fake.ops, generate: fake.generate },
      products: { list: vi.fn(() => Promise.resolve([])), create: vi.fn(), setRecurring: vi.fn() },
    });
    await router.load();
    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    await new Promise((r) => setTimeout(r, 300));
    expect(screen.queryByRole('region', { name: s('title') })).toBeNull();
    cleanup();

    fake.get.mockImplementation(() => Promise.reject(new Error('down')));
    const qc2 = createQueryClient();
    qc2.setDefaultOptions({ queries: { retry: false } });
    const router2 = createAppRouter({
      history: createMemoryHistory({ initialEntries: ['/compras'] }),
      queryClient: qc2,
      auth: fakeAuth(FAKE_ME),
      shopping: { get: fake.get, ops: fake.ops, generate: fake.generate },
      products: { list: vi.fn(() => Promise.resolve([])), create: vi.fn(), setRecurring: vi.fn() },
    });
    await router2.load();
    render(
      <QueryClientProvider client={qc2}>
        <RouterProvider router={router2} />
      </QueryClientProvider>,
    );
    await new Promise((r) => setTimeout(r, 300));
    expect(screen.queryByRole('region', { name: s('title') })).toBeNull();
  });
});

describe('Compras seasonal card needs household usage (047b)', () => {
  const none = () => {
    expect(screen.queryByRole('region', { name: s('title') })).toBeNull();
  };

  it('shows no card while the product rows are pending, then shows it', async () => {
    let release: (rows: never[]) => void = () => undefined;
    await setup(
      body(),
      false,
      () =>
        new Promise<never[]>((r) => {
          release = r;
        }),
    );
    await screen.findByText(t('screens.shopping.addLabel'));
    await new Promise((r) => setTimeout(r, 300));
    none();
    release([]);
    expect(await card()).toBeTruthy();
  });

  it('shows no card when the product rows failed to load', async () => {
    const list = vi.fn(() => Promise.reject(new Error('down')));
    await setup(body(), false, list);
    await screen.findByText(t('screens.shopping.addLabel'));
    await waitFor(() => {
      expect(list).toHaveBeenCalled();
    });
    await new Promise((r) => setTimeout(r, 300));
    none();
  });

  it('shows no card when every in-season item is habitual (null suggestion)', async () => {
    // Dec 2025: the week of THIS_START has Thursday in month 12.
    const rows = calendarJson.items
      .filter((i) => i.buy !== null && i.months.includes(12))
      .map((i) => ({
        key: `food:${String(i.buy)}`,
        custom: null,
        usage: { freq: 5, lastWeek: THIS_START },
        recurring: null,
      }));
    expect(rows.length).toBeGreaterThan(0);
    await setup(body(), false, () => Promise.resolve(rows));
    await screen.findByText(t('screens.shopping.addLabel'));
    await new Promise((r) => setTimeout(r, 500));
    none();
  });

  it('offers the one rarely bought item when all the others are habitual', async () => {
    const all = calendarJson.items.filter((i) => i.buy !== null && i.months.includes(12));
    const habitual = (i: (typeof all)[number]) => ({
      key: `food:${String(i.buy)}`,
      custom: null,
      usage: { freq: 5, lastWeek: THIS_START },
      recurring: null,
    });
    // Only the last one stays rarely bought, so it is the one the card must offer.
    const { ops } = await setup(body(), true, () =>
      Promise.resolve(all.slice(0, -1).map(habitual)),
    );
    const user = userEvent.setup();
    const c = await card();
    await user.click(within(c).getByRole('button', { name: /^Adicionar à lista: .+$/ }));
    await waitFor(() => {
      expect(ops).toHaveBeenCalled();
    });
    const adds = ops.mock.calls
      .flatMap((x) => [...(x[0] as readonly { op: string; key?: string }[])])
      .filter((o) => o.op === 'add');
    expect(adds).toHaveLength(1);
    expect(adds[0]?.key).toBe(`food:${String(all[all.length - 1]?.buy)}`);
  });
});

describe('seasonal dismissal store', () => {
  it('keeps only the last 8 weeks', () => {
    const mem = new Map<string, string>();
    const store = createSeasonalDismissStore(() => ({
      getItem: (k) => mem.get(k) ?? null,
      setItem: (k, v) => void mem.set(k, v),
    }));
    for (let i = 1; i <= 10; i++) store.dismiss(`2026-01-${String(i).padStart(2, '0')}`);
    expect(store.getSnapshot()).toHaveLength(8);
    expect(store.getSnapshot()[0]).toBe('2026-01-03');
  });

  it('reads as not dismissed on any storage error and still works', () => {
    const store = createSeasonalDismissStore(() => {
      throw new Error('denied');
    });
    expect(store.getSnapshot()).toEqual([]);
    store.dismiss('2026-01-05');
    expect(store.getSnapshot()).toEqual(['2026-01-05']);
  });

  it('ignores corrupt stored values', () => {
    const store = createSeasonalDismissStore(() => ({
      getItem: () => '{"a":1}',
      setItem: () => undefined,
    }));
    expect(store.getSnapshot()).toEqual([]);
  });
});
