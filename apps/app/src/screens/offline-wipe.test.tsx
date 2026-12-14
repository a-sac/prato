import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuthApi, Me } from '@/auth/api';
import { markSignedOut } from '@/auth/continuation';
import { meKey } from '@/auth/session';
import { t } from '@/i18n';
import { createQueryClient } from '@/lib/query-client';
import { createAppRouter } from '@/router';
import { ListSync } from '@/shopping/sync';
import { OfflineStore, memoryKeyValueStore } from '@/shopping/offline-store';
import type { KeyValueStore } from '@/shopping/offline-store';
import { FAKE_ME, fakeAuth } from '@/test/fake-auth';
import { fakeLeftovers } from '@/test/fake-leftovers';
import { fakePortion } from '@/test/fake-portion';
import { fakeShopping } from '@/test/fake-shopping';

vi.mock('@/lib/location', () => ({ leavePage: vi.fn() }));

vi.setConfig({ testTimeout: 30_000 });

afterEach(() => {
  cleanup();
  markSignedOut(false);
  onlineManager.setOnline(true);
});

const KEY = 'shopping.v1';
const SECRET = JSON.stringify({ householdId: 'h-1', userId: 'u-a', ops: [], marker: 'segredo' });

async function seeded() {
  const kv = memoryKeyValueStore();
  await kv.set(KEY, SECRET);
  return kv;
}

async function setup(auth: AuthApi, kv: KeyValueStore, path: string) {
  const queryClient = createQueryClient();
  const router = createAppRouter({
    history: createMemoryHistory({ initialEntries: ['/hoje', path] }),
    queryClient,
    auth,
    portion: fakePortion(),
    leftovers: fakeLeftovers(),
    shopping: fakeShopping(),
    offlineStorage: kv,
  });
  await router.load();
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { router, queryClient };
}

describe('AC8: the offline record does not outlive the person', () => {
  it('sign-out from Eu empties the store', async () => {
    const kv = await seeded();
    const auth = fakeAuth(FAKE_ME);
    const { router } = await setup(auth, kv, '/eu');
    const btn = await screen.findByRole('button', { name: t('screens.me.account.signOut') });
    auth.getMe.mockResolvedValue(null);
    await userEvent.click(btn);
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/entrar');
    });
    expect(await kv.get(KEY)).toBeUndefined();
  });

  it('sign-out must finish even when storage never answers', async () => {
    const kv = await seeded();
    const hung: KeyValueStore = { ...kv, delete: () => new Promise<void>(() => undefined) };
    const auth = fakeAuth(FAKE_ME);
    const { router, queryClient } = await setup(auth, hung, '/eu');
    queryClient.setQueryData(['seeded', 'pessoa-a'], { secret: 'Pessoa A' });
    const btn = await screen.findByRole('button', { name: t('screens.me.account.signOut') });
    auth.getMe.mockResolvedValue(null);
    await userEvent.click(btn);
    await waitFor(
      () => {
        expect(router.state.location.pathname).toBe('/entrar');
      },
      { timeout: 5_000 },
    );
    expect(queryClient.getQueryData(['seeded', 'pessoa-a'])).toBeUndefined();
  });

  it('an identity change empties the store', async () => {
    const kv = await seeded();
    let who: Me = FAKE_ME;
    const auth = fakeAuth(() => Promise.resolve(who));
    const { queryClient } = await setup(auth, kv, '/eu');
    await screen.findByRole('button', { name: t('screens.me.account.signOut') });
    who = { ...FAKE_ME, userId: 'u-z', name: 'Pessoa Z', email: 'z@example.com', household: null };
    await queryClient.invalidateQueries({ queryKey: meKey });
    await waitFor(async () => {
      expect(await kv.get(KEY)).toBeUndefined();
    });
  });

  it('"Não és tu?" on Autorizar empties the store', async () => {
    const kv = await seeded();
    const auth = fakeAuth(FAKE_ME);
    const signed =
      'response_type=code&client_id=x&redirect_uri=y&scope=prato&exp=1&ba_param=client_id&sig=abc';
    const { router } = await setup(auth, kv, `/autorizar?${signed}`);
    const notYou = await screen.findByRole('button', { name: t('oauth.notYou') });
    auth.getMe.mockResolvedValue(null);
    await userEvent.click(notYou);
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/entrar');
    });
    expect(await kv.get(KEY)).toBeUndefined();
  });

  it('product rows landing after the queue ended are not written back', async () => {
    const kv = memoryKeyValueStore();
    const offline = new OfflineStore(kv);
    const sync = new ListSync(fakeShopping(), new QueryClient(), offline);
    sync.dispose();
    await offline.wipe();
    sync.saveProducts('h-1', 'u-a', []);
    await offline.wipe();
    expect(await kv.get(KEY)).toBeUndefined();
  });
});
