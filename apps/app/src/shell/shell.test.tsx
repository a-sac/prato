import { QueryClientProvider, focusManager, onlineManager } from '@tanstack/react-query';
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LoadingState } from '@/components/states';
import { t } from '@/i18n';
import { createQueryClient } from '@/lib/query-client';
import { createAppRouter, routerDefaults } from '@/router';
import { NetworkError } from '@/auth/api';
import { meKey } from '@/auth/session';
import { FAKE_ME, fakeAuth } from '@/test/fake-auth';
import { AppLayout } from '@/shell/AppLayout';
import { RootLayout } from '@/shell/RootLayout';
import { Screen } from '@/shell/Screen';
import { NavigatedContext } from '@/shell/navigated';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  onlineManager.setOnline(true);
});

async function setup(path: string, auth = fakeAuth()) {
  const router = createAppRouter({
    history: createMemoryHistory({ initialEntries: [path] }),
    queryClient: createQueryClient(),
    auth,
  });
  await router.load();
  const queryClient = router.options.context.queryClient;
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await screen.findByRole('heading', { level: 1 });
  return router;
}

const tabs = [
  ['/hoje', 'nav.today'],
  ['/semana', 'nav.week'],
  ['/compras', 'nav.shopping'],
  ['/eu', 'nav.me'],
] as const;

const emptyKeys = {
  '/hoje': 'today',
  // '/semana' loads asynchronously (033c): covered by screens/semana.test.tsx.
  '/compras': 'shopping',
  '/eu': null,
} as const;

const axeOpts = { rules: { 'color-contrast': { enabled: false } } };

describe('shell', () => {
  it('AC1 redirects / to /hoje', async () => {
    const router = await setup('/');
    expect(router.state.location.pathname).toBe('/hoje');
    expect(router.history.length).toBe(1);
  });

  it.each(tabs)('AC1/AC3 %s renders one main, h1, nav; title set; axe clean', async (path, key) => {
    await setup(path);
    expect(document.querySelectorAll('main#conteudo')).toHaveLength(1);
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(t(key));
    expect(screen.getAllByRole('navigation')).toHaveLength(1);
    expect(document.title).toBe(t('shell.pageTitle', { page: t(key) }));
    expect(screen.getByRole('heading', { level: 1 })).not.toHaveFocus();
    const k = path === '/semana' || path === '/compras' ? undefined : emptyKeys[path];
    if (path === '/semana' || path === '/compras') {
      // Semana (033c) and Compras (042d) load asynchronously: see screens/semana.test.tsx and
      // screens/compras.test.tsx.
    } else if (k) {
      expect(
        screen.getByRole('heading', { level: 2, name: t(`screens.${k}.emptyTitle`) }),
      ).toBeInTheDocument();
      expect(screen.getByText(t(`screens.${k}.emptyBody`))).toBeInTheDocument();
    } else {
      // Eu: the Conta section replaced the placeholder (011d).
      expect(
        screen.getByRole('heading', { level: 2, name: t('screens.me.account.title') }),
      ).toBeInTheDocument();
    }
    const res = await axe.run(document.body, axeOpts);
    expect(res.violations).toEqual([]);
  });

  it('AC2/AC10 nav order, aria-current, classes, client navigation + focus', async () => {
    const router = await setup('/hoje');
    const nav = screen.getByRole('navigation', { name: t('nav.label') });
    expect(nav).toHaveClass('fixed', 'bottom-0', 'bg-surface', 'border-t', 'border-line');
    expect(nav.firstElementChild).toHaveClass('grid', 'grid-cols-4', 'h-[var(--prato-nav-h)]');
    const links = within(nav).getAllByRole('link');
    expect(links.map((l) => l.textContent)).toEqual(tabs.map(([, k]) => t(k)));
    for (const l of links) expect(l).toHaveClass('min-h-11', 'min-w-11');
    expect(nav.querySelectorAll('svg[aria-hidden="true"]')).toHaveLength(4);
    const marker = document.body;
    marker.dataset.noReload = '1';
    expect(links.filter((l) => l.getAttribute('aria-current') === 'page')).toHaveLength(1);
    expect(links[0]).toHaveClass('text-primary', 'font-semibold');
    expect(links[1]).toHaveClass('text-ink-muted');
    await userEvent.click(screen.getByRole('link', { name: t('nav.week') }));
    expect(router.state.location.pathname).toBe('/semana');
    expect(document.body.dataset.noReload).toBe('1');
    expect(links[1]).toHaveAttribute('aria-current', 'page');
    expect(links[0]).not.toHaveAttribute('aria-current');
    const h1 = await screen.findByRole('heading', { level: 1, name: t('nav.week') });
    await waitFor(() => {
      expect(h1).toHaveFocus();
    });
    expect(document.title).toBe(t('shell.pageTitle', { page: t('nav.week') }));
  });

  it('AC4 skip link is first tab stop and focuses main', async () => {
    await setup('/hoje');
    await userEvent.tab();
    const skip = screen.getByRole('link', { name: t('shell.skipToContent') });
    expect(skip).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    expect(document.getElementById('conteudo')).toHaveFocus();
  });

  it('AC5 404 has no nav and links to /hoje', async () => {
    const router = await setup('/qualquer/rota');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(t('notFound.title'));
    expect(screen.getByText(t('notFound.body'))).toBeInTheDocument();
    expect(screen.queryByRole('navigation')).toBeNull();
    expect(document.querySelectorAll('main#conteudo')).toHaveLength(1);
    const res = await axe.run(document.body, axeOpts);
    expect(res.violations).toEqual([]);
    await userEvent.click(screen.getByRole('link', { name: t('notFound.back') }));
    expect(router.state.location.pathname).toBe('/hoje');
  });

  it('AC9 offline status region stays mounted; only its content changes', async () => {
    await setup('/hoje');
    const region = screen.getByRole('status');
    expect(region).toHaveAttribute('aria-live', 'polite');
    expect(region).toBeEmptyDOMElement();
    act(() => {
      onlineManager.setOnline(false);
    });
    expect(await screen.findByText(t('states.offline'))).toBeInTheDocument();
    expect(screen.getByRole('status')).toBe(region);
    expect(region).toHaveTextContent(t('states.offline'));
    expect(region).toHaveClass('sticky', 'top-0', 'z-30');
    expect(region).not.toHaveClass('pt-[env(safe-area-inset-top)]');
    expect(region.querySelector('[data-offline-banner]')).toHaveClass(
      'pt-[env(safe-area-inset-top)]',
    );
    expect(region.querySelector('button, a, [tabindex]')).toBeNull();
    act(() => {
      onlineManager.setOnline(true);
    });
    expect(screen.getByRole('status')).toBe(region);
    expect(region).toBeEmptyDOMElement();
    expect(document.querySelector('[data-offline-banner]')).toBeNull();
  });

  it('AC4/AC5 main and nav use the nav offset and side insets', async () => {
    await setup('/hoje');
    const main = screen.getByRole('main');
    expect(main.className).toContain('pb-[calc(var(--prato-nav-offset)+0.5rem)]');
    expect(main.className).toContain('pl-[max(1rem,env(safe-area-inset-left))]');
    expect(main.className).toContain('pr-[max(1rem,env(safe-area-inset-right))]');
    const nav = screen.getByRole('navigation', { name: t('nav.label') });
    expect(nav.className).toContain('pl-[env(safe-area-inset-left)]');
    expect(nav.className).toContain('pr-[env(safe-area-inset-right)]');
    expect(nav.querySelector('.prato-nav-label')).not.toBeNull();
  });

  it('Screen remount without a new navigation does not steal focus', () => {
    const value = { id: 1, handled: { current: 0 } };
    const ui = (
      <NavigatedContext value={value}>
        <button type="button">outro</button>
        <Screen title="X" />
      </NavigatedContext>
    );
    const first = render(ui);
    expect(screen.getByRole('heading', { level: 1 })).toHaveFocus();
    first.unmount();
    render(ui);
    screen.getByRole('button', { name: 'outro' }).focus();
    cleanup();
    render(ui);
    expect(screen.getByRole('heading', { level: 1 })).not.toHaveFocus();
  });

  it('error after client-side navigation moves focus to its heading and sets title', async () => {
    const root = createRootRoute({ component: RootLayout });
    const home = createRoute({
      getParentRoute: () => root,
      path: '/',
      component: () => <h1>home</h1>,
    });
    const boom = createRoute({
      getParentRoute: () => root,
      path: '/boom',
      loader: () => Promise.reject(new Error('x')),
    });
    const router = createRouter({
      routeTree: root.addChildren([home, boom]),
      history: createMemoryHistory({ initialEntries: ['/'] }),
      ...routerDefaults,
    });
    render(<RouterProvider router={router} />);
    await screen.findByRole('heading', { level: 1, name: 'home' });
    await act(async () => {
      router.history.push('/boom');
      await router.load();
    });
    const h1 = await screen.findByRole('heading', { level: 1, name: t('states.error.title') });
    await waitFor(() => {
      expect(h1).toHaveFocus();
    });
    expect(document.title).toBe(t('shell.pageTitle', { page: t('states.error.title') }));
  });

  it('AC9 offline banner on tab and 404, axe clean', async () => {
    await setup('/hoje');
    expect(screen.queryByText(t('states.offline'))).toBeNull();
    act(() => {
      onlineManager.setOnline(false);
    });
    expect(await screen.findByText(t('states.offline'))).toBeInTheDocument();
    expect(screen.getByText(t('states.offline')).closest('[data-tone]')).toHaveClass(
      'bg-warning-soft',
      'text-ink',
      'border-warning',
    );
    const res = await axe.run(document.body, axeOpts);
    expect(res.violations).toEqual([]);
    act(() => {
      onlineManager.setOnline(true);
    });
    expect(screen.queryByText(t('states.offline'))).toBeNull();
    cleanup();
    await setup('/nada');
    act(() => {
      onlineManager.setOnline(false);
    });
    expect(await screen.findByText(t('states.offline'))).toBeInTheDocument();
  });

  it('AC11 route structure', async () => {
    const router = await setup('/hoje');
    for (const id of ['/_app/hoje', '/_app/semana', '/_app/compras', '/_app/eu']) {
      expect(
        (router.routesById as Record<string, { parentRoute: { id: string } }>)[id]?.parentRoute.id,
      ).toBe('/_app');
    }
    expect(router.options.context.queryClient).toBeDefined();
  });

  it('AC9 banner shows when the app starts offline', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    await setup('/hoje');
    expect(await screen.findByText(t('states.offline'))).toBeInTheDocument();
  });

  it('AC7 loading skeleton is aria-hidden', () => {
    const { container } = render(<LoadingState />);
    expect(container.querySelector('[aria-hidden="true"]')).not.toBeNull();
  });

  it('AC3 focus and title follow every navigation, incl. back to the entry tab', async () => {
    await setup('/hoje');
    const steps = [['nav.week'], ['nav.today'], ['nav.me'], ['nav.today']] as const;
    for (const [key] of steps) {
      await userEvent.click(screen.getByRole('link', { name: t(key) }));
      const h1 = await screen.findByRole('heading', { level: 1, name: t(key) });
      await waitFor(() => {
        expect(h1).toHaveFocus();
      });
      expect(document.title).toBe(t('shell.pageTitle', { page: t(key) }));
    }
  });

  it('AC3 404 -> back to Hoje moves focus to h1', async () => {
    await setup('/qualquer/rota');
    await userEvent.click(screen.getByRole('link', { name: t('notFound.back') }));
    const h1 = await screen.findByRole('heading', { level: 1, name: t('nav.today') });
    await waitFor(() => {
      expect(h1).toHaveFocus();
    });
  });

  it('AC4 tab order: skip link then the four nav links', async () => {
    await setup('/hoje');
    const names = [t('shell.skipToContent'), ...tabs.map(([, k]) => t(k))];
    for (const name of names) {
      await userEvent.tab();
      expect(screen.getByRole('link', { name })).toHaveFocus();
    }
  });

  it('AC6 error state renders inside the shell with nav usable', async () => {
    let calls = 0;
    const root = createRootRoute({ component: RootLayout });
    const layout = createRoute({ getParentRoute: () => root, id: '_app', component: AppLayout });
    const boom = createRoute({
      getParentRoute: () => layout,
      path: '/hoje',
      loader: () => {
        calls += 1;
        if (calls === 1) throw new Error('boom-secret');
      },
      component: () => <h1>ok</h1>,
    });
    const queryClient = createQueryClient();
    const router = createRouter({
      routeTree: root.addChildren([layout.addChildren([boom])]),
      history: createMemoryHistory({ initialEntries: ['/hoje'] }),
      context: { queryClient, auth: fakeAuth() },
      ...routerDefaults,
    });
    await router.load();
    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: t('nav.label') })).toBeInTheDocument();
    expect(screen.queryByText(/boom-secret/)).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: t('states.error.retry') }));
    expect(await screen.findByRole('heading', { name: 'ok' })).toBeInTheDocument();
  });

  it('AC10 safe-area padding on nav and main', async () => {
    await setup('/hoje');
    expect(screen.getByRole('navigation')).toHaveClass('pb-[env(safe-area-inset-bottom)]');
    expect(document.getElementById('conteudo')).toHaveClass(
      'pb-[calc(var(--prato-nav-offset)+0.5rem)]',
    );
  });
});

describe('session guard (011b AC3)', () => {
  it.each([
    ['/semana?x=1', '/entrar?next=%2Fsemana%3Fx%3D1'],
    ['/compras', '/entrar?next=%2Fcompras'],
    ['/hoje', '/entrar'],
    ['/', '/entrar'],
  ])('signed out at %s → %s (replace)', async (from, to) => {
    const router = await setup(from, fakeAuth(null));
    expect(router.state.location.href).toBe(to);
    expect(router.history.length).toBe(1);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(t('auth.signIn.title'));
    expect(screen.queryByRole('navigation')).toBeNull();
  });

  it('NotFound stays public', async () => {
    const auth = fakeAuth(null);
    const router = await setup('/qualquer/rota', auth);
    expect(router.state.location.pathname).toBe('/qualquer/rota');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(t('notFound.title'));
  });

  it('a failed check shows ErrorState in main, no redirect and no tab; retry recovers', async () => {
    let fail = true;
    const auth = fakeAuth(() =>
      fail ? Promise.reject(new Error('boom-secret')) : Promise.resolve(FAKE_ME),
    );
    const router = await setup('/semana', auth);
    expect(router.state.location.pathname).toBe('/semana');
    const main = screen.getByRole('main');
    expect(main).toHaveAttribute('id', 'conteudo');
    expect(within(main).getByRole('alert')).toBeInTheDocument();
    expect(screen.queryByRole('navigation')).toBeNull();
    expect(screen.queryByText(/boom-secret/)).toBeNull();
    expect(screen.queryByText(t('screens.week.emptyTitle'))).toBeNull();
    expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
    fail = false;
    await userEvent.click(screen.getByRole('button', { name: t('states.error.retry') }));
    expect(
      await screen.findByRole('heading', { level: 1, name: t('nav.week') }),
    ).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: t('nav.label') })).toBeInTheDocument();
  });

  it('offline cold start shows the error state with the offline banner', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    await setup(
      '/hoje',
      fakeAuth(() => Promise.reject(new Error('x'))),
    );
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(t('states.error.title'));
    expect(screen.getByText(t('states.offline'))).toBeInTheDocument();
  });

  it('pending check shows LoadingState inside main', async () => {
    const router = createAppRouter({
      history: createMemoryHistory({ initialEntries: ['/hoje'] }),
      queryClient: createQueryClient(),
      auth: fakeAuth(() => new Promise(() => undefined)),
    });
    render(
      <QueryClientProvider client={router.options.context.queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    const loading = await screen.findByText(t('states.loading'), undefined, { timeout: 3000 });
    expect(loading.closest('main#conteudo')).not.toBeNull();
    expect(screen.queryByRole('navigation')).toBeNull();
  });

  it('a session renders the tab and the guard passes `me` into the context', async () => {
    const router = await setup('/eu');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(t('nav.me'));
    const match = router.state.matches.find((m) => m.routeId === '/_app');
    expect(match?.context).toMatchObject({ me: FAKE_ME });
  });

  it('the session turning null on a focus refetch sends the tab to Entrar', async () => {
    let me: typeof FAKE_ME | null = FAKE_ME;
    const auth = fakeAuth(() => Promise.resolve(me));
    const router = await setup('/semana?x=1', auth);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(t('nav.week'));
    me = null;
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await waitFor(() => {
      expect(router.state.location.href).toBe('/entrar?next=%2Fsemana%3Fx%3D1');
    });
    expect(
      await screen.findByRole('heading', { level: 1, name: t('auth.signIn.title') }),
    ).toBeInTheDocument();
    focusManager.setFocused(undefined);
  });

  const focusRefetch = () => {
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
  };
  const OTHER = { ...FAKE_ME, userId: 'u-b', name: 'Pessoa B', email: 'b@example.com' };

  it('a different user on a focus refetch clears every other query and re-runs the guard', async () => {
    let me: typeof FAKE_ME = FAKE_ME;
    const auth = fakeAuth(() => Promise.resolve(me));
    const router = await setup('/semana', auth);
    const { queryClient } = router.options.context;
    queryClient.setQueryData(['seeded', 'person-a'], { secret: 'Pessoa A' });
    me = OTHER;
    focusRefetch();
    await waitFor(() => {
      expect(queryClient.getQueryData(['seeded', 'person-a'])).toBeUndefined();
    });
    expect(queryClient.getQueryData(meKey)).toEqual(OTHER);
    await waitFor(() => {
      const match = router.state.matches.find((m) => m.routeId === '/_app');
      expect(match?.context).toMatchObject({ me: OTHER });
    });
    expect(router.state.location.pathname).toBe('/semana');
    focusManager.setFocused(undefined);
  });

  it('the same user on a focus refetch keeps the cache', async () => {
    const auth = fakeAuth();
    const router = await setup('/semana', auth);
    const { queryClient } = router.options.context;
    queryClient.setQueryData(['seeded', 'person-a'], { secret: 'Pessoa A' });
    focusRefetch();
    await waitFor(() => {
      expect(auth.getMe).toHaveBeenCalledTimes(2);
    });
    expect(queryClient.getQueryData(['seeded', 'person-a'])).toEqual({ secret: 'Pessoa A' });
    focusManager.setFocused(undefined);
  });

  it('the session turning null clears every other query before Entrar', async () => {
    let me: typeof FAKE_ME | null = FAKE_ME;
    const auth = fakeAuth(() => Promise.resolve(me));
    const router = await setup('/semana', auth);
    const { queryClient } = router.options.context;
    queryClient.setQueryData(['seeded', 'person-a'], { secret: 'Pessoa A' });
    me = null;
    focusRefetch();
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/entrar');
    });
    expect(queryClient.getQueryData(['seeded', 'person-a'])).toBeUndefined();
    focusManager.setFocused(undefined);
  });

  it('a stale cached session and a network failure on a tab change keep the tab', async () => {
    let fail = false;
    const auth = fakeAuth(() =>
      fail ? Promise.reject(new NetworkError()) : Promise.resolve(FAKE_ME),
    );
    const router = await setup('/hoje', auth);
    const { queryClient } = router.options.context;
    queryClient.setQueryData(meKey, FAKE_ME, { updatedAt: Date.now() - 10 * 60_000 });
    fail = true;
    await userEvent.click(screen.getByRole('link', { name: t('nav.week') }));
    expect(
      await screen.findByRole('heading', { level: 1, name: t('nav.week') }),
    ).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/semana');
    expect(screen.getByRole('navigation', { name: t('nav.label') })).toBeInTheDocument();
    expect(screen.queryByText(t('states.error.title'))).toBeNull();
    // Revalidated in the background, not awaited.
    expect(auth.getMe.mock.calls.length).toBeGreaterThan(1);
  });

  it('a network failure on a cold start shows the error state at once (no retry wait)', async () => {
    const auth = fakeAuth(() => Promise.reject(new NetworkError()));
    const started = Date.now();
    await setup('/hoje', auth);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(t('states.error.title'));
    expect(auth.getMe).toHaveBeenCalledTimes(1);
    expect(Date.now() - started).toBeLessThan(900);
  });
});
