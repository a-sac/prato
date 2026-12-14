import { QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { t } from '@/i18n';
import { createQueryClient } from '@/lib/query-client';
import { createAppRouter } from '@/router';
import type { ProductsApi } from '@/shopping/api';
import { ShoppingLoadError } from '@/shopping/list-api';
import type { ListWeek, ShoppingApi, ShoppingBody } from '@/shopping/list-api';
import { OfflineStore, memoryKeyValueStore } from '@/shopping/offline-store';
import { FAKE_ME, fakeAuth } from '@/test/fake-auth';
import { NEXT_START, THIS_START, fakeShopping, itemBody, shoppingBody } from '@/test/fake-shopping';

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
const body = (items: ShoppingBody['items']) =>
  shoppingBody({
    weeks: [week(THIS_START, { status: 'aprovada', list: LIST }), week(NEXT_START)],
    items,
  });
const HOUSEHOLD = FAKE_ME.household?.id ?? '';

async function setup(api: ShoppingApi, offline: OfflineStore, kv = memoryKeyValueStore()) {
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
    shopping: api,
    products,
    offlineStorage: kv,
  });
  await router.load();
  // The router builds its own store over `kv`; keep a handle on the same data for the asserts.
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { offline, kv };
}

describe('Compras offline (042f)', () => {
  it('shows "Por sincronizar (n)" while checks wait, then sends them when the network is back', async () => {
    const user = userEvent.setup();
    const fake = fakeShopping(
      body([itemBody('a', { name: 'Arroz' }), itemBody('b', { name: 'Leite' })]),
    );
    let down = true;
    const api: ShoppingApi = {
      get: fake.get,
      generate: fake.generate,
      ops: (list) => (down ? Promise.resolve({ ok: false, error: 'network' }) : fake.ops(list)),
    };
    const kv = memoryKeyValueStore();
    await setup(api, new OfflineStore(kv), kv);
    onlineManager.setOnline(false);
    await user.click(await screen.findByRole('checkbox', { name: /Arroz/ }));
    await user.click(screen.getByRole('checkbox', { name: /Leite/ }));
    expect(await screen.findByText(s('pending', { n: 2 }))).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /Arroz/ })).toBeChecked();
    // The queue is on the phone, under the household.
    const stored = new OfflineStore(kv);
    await waitFor(async () => {
      expect((await stored.loadQueue(HOUSEHOLD, 'u-a')).ops).toHaveLength(2);
    });
    down = false;
    onlineManager.setOnline(true);
    await waitFor(() => {
      expect(screen.queryByText(s('pending', { n: 2 }))).not.toBeInTheDocument();
    });
    expect(fake.state.items.filter((i) => i.checked)).toHaveLength(2);
    await waitFor(async () => {
      expect((await stored.loadQueue(HOUSEHOLD, 'u-a')).ops).toEqual([]);
    });
  });

  it('shows "Por sincronizar (n)" while online as long as a write is not answered', async () => {
    const user = userEvent.setup();
    const fake = fakeShopping(body([itemBody('a', { name: 'Arroz' })]));
    let answer: () => void = () => undefined;
    const api: ShoppingApi = {
      get: fake.get,
      generate: fake.generate,
      ops: (list) =>
        new Promise((resolve) => {
          answer = () => {
            resolve(fake.ops(list));
          };
        }),
    };
    const kv = memoryKeyValueStore();
    await setup(api, new OfflineStore(kv), kv);
    await user.click(await screen.findByRole('checkbox', { name: /Arroz/ }));
    const note = await screen.findByText(s('pending', { n: 1 }));
    expect(note.closest('[aria-live="polite"]')).not.toBeNull();
    answer();
    await waitFor(() => {
      expect(screen.queryByText(s('pending', { n: 1 }))).not.toBeInTheDocument();
    });
  });

  it('shows the last snapshot when the load fails offline', async () => {
    const kv = memoryKeyValueStore();
    const seed = new OfflineStore(kv);
    await seed.saveSnapshot(HOUSEHOLD, 'u-a', body([itemBody('a', { name: 'Arroz' })]));
    const api: ShoppingApi = {
      ...fakeShopping(),
      get: () => Promise.reject(new ShoppingLoadError(0)),
    };
    await setup(api, seed, kv);
    expect(await screen.findByRole('checkbox', { name: /Arroz/ })).toBeInTheDocument();
  });

  it('does not show the snapshot of another household', async () => {
    const kv = memoryKeyValueStore();
    const seed = new OfflineStore(kv);
    await seed.saveSnapshot('other-household', 'u-a', body([itemBody('a', { name: 'Arroz' })]));
    const api: ShoppingApi = {
      ...fakeShopping(),
      get: () => Promise.reject(new ShoppingLoadError(0)),
    };
    await setup(api, seed, kv);
    expect(await screen.findByRole('button', { name: 'Tentar outra vez' })).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: /Arroz/ })).not.toBeInTheDocument();
  });

  it('a queue left by a previous visit is sent after a remount', async () => {
    const kv = memoryKeyValueStore();
    const seed = new OfflineStore(kv);
    await seed.saveQueue(HOUSEHOLD, 'u-a', {
      ops: [{ op: 'check', id: 'a', value: true, at: Date.now() }],
      products: {},
    });
    const fake = fakeShopping(body([itemBody('a', { name: 'Arroz' })]));
    await setup(fake, seed, kv);
    await waitFor(() => {
      expect(fake.state.items.find((i) => i.id === 'a')?.checked).toBe(true);
    });
  });

  it('never sends a queue stored for another household', async () => {
    const kv = memoryKeyValueStore();
    const seed = new OfflineStore(kv);
    await seed.saveQueue('other-household', 'u-a', {
      ops: [{ op: 'check', id: 'a', value: true, at: Date.now() }],
      products: {},
    });
    const fake = fakeShopping(body([itemBody('a', { name: 'Arroz' })]));
    await setup(fake, seed, kv);
    await screen.findByRole('checkbox', { name: /Arroz/ });
    expect(fake.ops).not.toHaveBeenCalled();
  });
  it('AC8: ignored ops after a flush show the notice with the refreshed list, then clear it', async () => {
    const user = userEvent.setup();
    const fake = fakeShopping(body([itemBody('a', { name: 'Arroz' })]));
    const api: ShoppingApi = {
      get: fake.get,
      generate: fake.generate,
      // The server turns the check down: the answer is the list as it really is.
      ops: () =>
        Promise.resolve({
          ok: true,
          body: body([itemBody('a', { name: 'Arroz', checked: false })]),
          ignored: 1,
        }),
    };
    const kv = memoryKeyValueStore();
    await setup(api, new OfflineStore(kv), kv);
    await user.click(await screen.findByRole('checkbox', { name: /Arroz/ }));
    expect(await screen.findByText(s('syncIgnored'))).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /Arroz/ })).not.toBeChecked();
    await waitFor(
      () => {
        expect(screen.queryByText(s('syncIgnored'))).not.toBeInTheDocument();
      },
      { timeout: 10_000 },
    );
  });
});
