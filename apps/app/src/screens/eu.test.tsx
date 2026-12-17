import { QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Me, AuthResult } from '@/auth/api';
import { markSignedOut } from '@/auth/continuation';
import { t } from '@/i18n';
import { createQueryClient } from '@/lib/query-client';
import { createAppRouter } from '@/router';
import { FAKE_ME, fakeAuth } from '@/test/fake-auth';
import { fakeLeftovers } from '@/test/fake-leftovers';
import { fakePortion } from '@/test/fake-portion';

afterEach(() => {
  cleanup();
  markSignedOut(false);
  vi.restoreAllMocks();
  onlineManager.setOnline(true);
});

const axeOpts = { rules: { 'color-contrast': { enabled: false } } };

async function setup(auth = fakeAuth(), path = '/eu') {
  const queryClient = createQueryClient();
  const history = createMemoryHistory({ initialEntries: ['/hoje', path] });
  const router = createAppRouter({
    history,
    queryClient,
    auth,
    portion: fakePortion(),
    leftovers: fakeLeftovers(),
  });
  await router.load();
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await screen.findByRole('heading', { level: 1, name: t('nav.me') });
  return { router, queryClient };
}

const signOutBtn = () =>
  screen.getByRole('button', {
    name: new RegExp(
      `^(${t('screens.me.account.signOut')}|${t('screens.me.account.signingOut')})$`,
    ),
  });

/** A signed-in fake whose session ends when `signOut` succeeds (like the server). */
function sessionAuth(me: Me = FAKE_ME) {
  let current: Me | null = me;
  const auth = fakeAuth(() => Promise.resolve(current));
  auth.signOut.mockImplementation(() => {
    current = null;
    return Promise.resolve({ ok: true });
  });
  return auth;
}

describe('Eu → Conta (011d AC6)', () => {
  it('shows the own name and email from `me`; neutral button; axe clean', async () => {
    await setup();
    const h2 = screen.getByRole('heading', { level: 2, name: t('screens.me.account.title') });
    const section = h2.closest('section');
    expect(section).not.toBeNull();
    expect(section).toHaveTextContent(t('screens.me.account.signedInAs', { name: FAKE_ME.name }));
    expect(section).toHaveTextContent(FAKE_ME.email);
    const btn = signOutBtn();
    expect(btn).toHaveAttribute('type', 'button');
    expect(btn).toHaveClass('min-h-11', 'min-w-11');
    expect(btn.className).not.toMatch(/tomato|destructive|red/);
    expect(screen.queryByText('Ainda não há nada aqui')).toBeNull();
    expect(
      within(screen.getByRole('region', { name: t('screens.me.account.title') })).getByRole(
        'alert',
      ),
    ).toBeEmptyDOMElement();
    expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
  });

  it('a `me` with extra fields renders none of them', async () => {
    const leaky = {
      ...FAKE_ME,
      token: 'tok-segredo',
      partnerEmail: 'b@example.com',
      person: { name: 'Pessoa B' },
    };
    await setup(fakeAuth(() => Promise.resolve(leaky)));
    expect(document.body.textContent).toContain(FAKE_ME.email);
    for (const s of ['tok-segredo', 'b@example.com', 'Pessoa B']) {
      expect(document.body.textContent).not.toContain(s);
    }
  });

  it('a long email wraps (break-all), never forcing horizontal scroll', async () => {
    const email = `${'a'.repeat(64)}@${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(58)}.pt`;
    expect(email).toHaveLength(254);
    await setup(fakeAuth({ ...FAKE_ME, email }));
    expect(screen.getByText(email)).toHaveClass('break-all');
  });
});

describe('Sign-out (011d AC7)', () => {
  it('one tap: signOut → cache empty → exactly /entrar (replace); Back lands on Entrar', async () => {
    const auth = sessionAuth();
    const { router, queryClient } = await setup(auth);
    queryClient.setQueryData(['seeded', 'pessoa-a'], { secret: 'Pessoa A' });
    const order: string[] = [];
    auth.signOut.mockImplementation(() => {
      order.push(`signOut:${String(queryClient.getQueryCache().getAll().length > 0)}`);
      return Promise.resolve({ ok: true });
    });
    auth.getMe.mockImplementation(() => Promise.resolve(order.length ? null : FAKE_ME));
    const length = router.history.length;
    await userEvent.click(signOutBtn());
    await waitFor(() => {
      expect(router.state.location.href).toBe('/entrar');
    });
    await screen.findByRole('heading', { level: 1, name: t('auth.signIn.title') });
    expect(order).toEqual(['signOut:true']);
    expect(auth.signOut).toHaveBeenCalledTimes(1);
    expect(router.state.location.searchStr).toBe('');
    expect(router.history.length).toBe(length);
    expect(queryClient.getQueryData(['seeded', 'pessoa-a'])).toBeUndefined();
    expect(queryClient.getQueryData(['me'])).not.toEqual(FAKE_ME);
    // Back: the previous entry is a guarded tab; signed out, the guard lands on Entrar.
    await act(async () => {
      router.history.back();
      await new Promise((r) => setTimeout(r, 50));
    });
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/entrar');
    });
    expect(screen.queryByRole('navigation')).toBeNull();
    // Back must not leave the previous tab in the Entrar URL for the next person.
    expect(router.state.location.searchStr).toBe('');
  });

  it('Back from Entrar to the previous tab (/semana, /eu) lands on /entrar with no next', async () => {
    const auth = sessionAuth();
    const queryClient = createQueryClient();
    const history = createMemoryHistory({ initialEntries: ['/semana', '/eu'] });
    const router = createAppRouter({ history, queryClient, auth });
    await router.load();
    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    await screen.findByRole('heading', { level: 1, name: t('nav.me') });
    await userEvent.click(signOutBtn());
    await screen.findByRole('heading', { level: 1, name: t('auth.signIn.title') });
    await act(async () => {
      router.history.back();
      await new Promise((r) => setTimeout(r, 50));
    });
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/entrar');
    });
    expect(router.state.location.href).toBe('/entrar');
  });

  it('a double tap sends one request; pending state is aria-disabled; axe clean', async () => {
    let resolve: (r: AuthResult) => void = () => undefined;
    const auth = fakeAuth();
    auth.signOut.mockImplementation(() => new Promise((r) => (resolve = r)));
    await setup(auth);
    await userEvent.click(signOutBtn());
    await userEvent.click(signOutBtn());
    await userEvent.keyboard('{Enter}');
    expect(auth.signOut).toHaveBeenCalledTimes(1);
    expect(signOutBtn()).toHaveAttribute('aria-disabled', 'true');
    expect(signOutBtn()).toHaveTextContent(t('screens.me.account.signingOut'));
    expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
    await act(async () => {
      resolve({ ok: false, error: { status: 500 } });
      await Promise.resolve();
    });
  });

  it.each([
    ['network', 'network'],
    ['403', { status: 403, code: 'FORBIDDEN' }],
    ['429', { status: 429, code: 'TOO_MANY_REQUESTS' }],
    ['500', { status: 500 }],
    ['503', { status: 503 }],
  ] as const)(
    'failure (%s): stays on /eu, cache untouched, alert; a second tap retries',
    async (_n, error) => {
      const auth = fakeAuth();
      auth.signOut.mockResolvedValue({ ok: false, error });
      const { router, queryClient } = await setup(auth);
      queryClient.setQueryData(['seeded', 'pessoa-a'], { secret: 'x' });
      await userEvent.click(signOutBtn());
      await waitFor(() => {
        expect(
          within(screen.getByRole('region', { name: t('screens.me.account.title') })).getByRole(
            'alert',
          ),
        ).toHaveTextContent(t('screens.me.account.signOutFailed'));
      });
      expect(router.state.location.pathname).toBe('/eu');
      expect(queryClient.getQueryData(['seeded', 'pessoa-a'])).toEqual({ secret: 'x' });
      expect(queryClient.getQueryData(['me'])).toEqual(FAKE_ME);
      expect(signOutBtn()).not.toHaveAttribute('aria-disabled');
      expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
      await userEvent.click(signOutBtn());
      await waitFor(() => {
        expect(auth.signOut).toHaveBeenCalledTimes(2);
      });
    },
  );

  it('the guard refetch racing the clear never leaves a `next` behind', async () => {
    const auth = sessionAuth();
    const { router, queryClient } = await setup(auth);
    // Make the `me` observer refetch the moment the cache is cleared.
    const clear = queryClient.clear.bind(queryClient);
    vi.spyOn(queryClient, 'clear').mockImplementation(() => {
      clear();
      void queryClient.refetchQueries();
      void queryClient.query({ queryKey: ['me'], queryFn: () => auth.getMe() });
    });
    await userEvent.click(signOutBtn());
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/entrar');
    });
    await new Promise((r) => setTimeout(r, 50));
    expect(router.state.location.href).toBe('/entrar');
  });
});
