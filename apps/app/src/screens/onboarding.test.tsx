import { QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAuthApi } from '@/auth/api';
import type { AuthApi, Me } from '@/auth/api';
import { markSignedOut } from '@/auth/continuation';
import type { HouseholdApi, HouseholdResult } from '@/household/api';
import { INVITE_STORAGE_KEY } from '@/household/invite-token';
import { t } from '@/i18n';
import { createQueryClient } from '@/lib/query-client';
import { createAppRouter } from '@/router';
import { FAKE_HOUSEHOLD, FAKE_ME, FAKE_ME_NO_HOUSEHOLD, fakeAuth } from '@/test/fake-auth';
import { fakeHousehold } from '@/test/fake-household';

const TOKEN = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMN_-0';
const axeOpts = { rules: { 'color-contrast': { enabled: false } } };

beforeEach(() => {
  sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  markSignedOut(false);
  vi.restoreAllMocks();
  onlineManager.setOnline(true);
  sessionStorage.clear();
});

async function setup(
  path: string,
  {
    auth = fakeAuth(FAKE_ME_NO_HOUSEHOLD),
    household = fakeHousehold(),
    entries = [] as string[],
  }: { auth?: AuthApi; household?: HouseholdApi; entries?: string[] } = {},
) {
  const queryClient = createQueryClient();
  const history = createMemoryHistory({ initialEntries: [...entries, path] });
  const router = createAppRouter({ history, queryClient, auth, household });
  await router.load();
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await screen.findByRole('heading', { level: 1 });
  return { router, queryClient, history };
}

/** A fake whose `me` gains a household once `join` runs (like the server after create/accept). */
function joiningAuth(start: Me = FAKE_ME_NO_HOUSEHOLD) {
  let current: Me | null = start;
  const auth = fakeAuth(() => Promise.resolve(current));
  return {
    auth,
    join: () => {
      current = { ...start, household: FAKE_HOUSEHOLD };
    },
    signOut: () => {
      current = null;
    },
  };
}

const h1 = () => screen.getByRole('heading', { level: 1 });
const nameInput = () => screen.getByLabelText(t('screens.household.create.name'));
const createBtn = () =>
  screen.getByRole('button', {
    name: new RegExp(
      `^(${t('screens.household.create.submit')}|${t('screens.household.create.pending')})$`,
    ),
  });
const joinBtn = () =>
  screen.getByRole('button', {
    name: new RegExp(
      `^(${t('screens.household.accept.submit')}|${t('screens.household.accept.pending')})$`,
    ),
  });
const dangerAlerts = () => screen.getAllByRole('alert');

describe('household guard (012c AC2)', () => {
  it.each(['/hoje', '/semana', '/compras', '/eu'])(
    'no household, no token: %s → /casa/nova (replace)',
    async (path) => {
      const { router } = await setup(path, { entries: [] });
      expect(router.state.location.href).toBe('/casa/nova');
      expect(router.history.length).toBe(1);
      expect(h1()).toHaveTextContent(t('screens.household.create.title'));
      expect(screen.queryByRole('navigation')).toBeNull();
    },
  );

  it('no household, a pending token: /hoje → /convite', async () => {
    sessionStorage.setItem(INVITE_STORAGE_KEY, TOKEN);
    const { router } = await setup('/hoje');
    expect(router.state.location.href).toBe('/convite');
    expect(h1()).toHaveTextContent(t('screens.household.accept.title'));
  });

  it('a household: /casa/nova → /hoje; tabs render with the nav', async () => {
    const { router } = await setup('/casa/nova', { auth: fakeAuth(FAKE_ME) });
    expect(router.state.location.href).toBe('/hoje');
    expect(screen.getByRole('navigation')).toBeInTheDocument();
  });

  it.each(['/casa/nova', '/convite'])('signed out: %s → Entrar with next=<path>', async (path) => {
    const { router } = await setup(path, { auth: fakeAuth(null) });
    expect(router.state.location.pathname).toBe('/entrar');
    expect(router.state.location.search).toEqual({ next: path });
  });

  it('a malformed household in /api/me fails closed into the error state (AC1)', async () => {
    const body = {
      user: { id: 'u-a', name: 'Pessoa A', email: 'a@example.com' },
      household: { id: 'h', name: null, role: 'admin' },
    };
    const auth = createAuthApi(
      {
        signIn: { email: () => Promise.reject(new Error('unused')) },
        signUp: { email: () => Promise.reject(new Error('unused')) },
        signOut: () => Promise.reject(new Error('unused')),
        oauth2: { consent: () => Promise.reject(new Error('unused')) },
      },
      () => Promise.resolve(new Response(JSON.stringify(body), { status: 200 })),
    );
    const { router } = await setup('/hoje', { auth });
    expect(router.state.location.pathname).toBe('/hoje');
    expect(h1()).toHaveTextContent(t('states.error.title'));
    expect(screen.queryByRole('navigation')).toBeNull();
  });
});

describe('fragment capture (012c AC4)', () => {
  it('signed out: stores the token before any request, strips the hash, next=/convite', async () => {
    const auth = fakeAuth(null);
    const seen: (string | null)[] = [];
    auth.getMe.mockImplementation(() => {
      seen.push(sessionStorage.getItem(INVITE_STORAGE_KEY));
      return Promise.resolve(null);
    });
    const { router } = await setup(`/convite#${TOKEN}`, { auth });
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((v) => v === TOKEN)).toBe(true);
    expect(sessionStorage.getItem(INVITE_STORAGE_KEY)).toBe(TOKEN);
    expect(router.state.location.pathname).toBe('/entrar');
    expect(router.state.location.searchStr).toBe('?next=%2Fconvite');
    expect(router.state.location.hash).toBe('');
    expect(router.history.length).toBe(1);
    expect(router.state.location.href).not.toContain(TOKEN);
  });

  it('signed in: /convite#<t> → /convite with no hash; nothing is sent on load', async () => {
    const household = fakeHousehold();
    const { router } = await setup(`/convite#${TOKEN}`, { household });
    expect(router.state.location.href).toBe('/convite');
    expect(router.history.length).toBe(1);
    expect(sessionStorage.getItem(INVITE_STORAGE_KEY)).toBe(TOKEN);
    expect(household.acceptInvite).not.toHaveBeenCalled();
    expect(document.title).not.toContain(TOKEN);
  });

  it.each(['short', `${TOKEN}x`, `${TOKEN.slice(1)}=`])(
    'a malformed fragment (%s) removes any stored token → invalid copy',
    async (frag) => {
      sessionStorage.setItem(INVITE_STORAGE_KEY, TOKEN);
      const { router } = await setup(`/convite#${frag}`);
      expect(router.state.location.href).toBe('/convite');
      expect(sessionStorage.getItem(INVITE_STORAGE_KEY)).toBeNull();
      expect(screen.getByText(t('screens.household.accept.invalid'))).toBeInTheDocument();
    },
  );
});

describe('continuation (012c AC5)', () => {
  it('Entrar with next=/convite lands on /convite after sign-in; the token is still stored', async () => {
    let me: Me | null = null;
    const auth = fakeAuth(() => Promise.resolve(me));
    auth.signIn.mockImplementation(() => {
      me = FAKE_ME_NO_HOUSEHOLD;
      return Promise.resolve({ ok: true });
    });
    const { router } = await setup(`/convite#${TOKEN}`, { auth });
    expect(router.state.location.href).toBe('/entrar?next=%2Fconvite');
    const link = screen.getByRole('link', { name: t('auth.signUp.title') });
    expect(link).toHaveAttribute('href', '/criar-conta?next=%2Fconvite');
    await userEvent.type(screen.getByLabelText(t('auth.fields.email')), 'e@example.com');
    await userEvent.type(screen.getByLabelText(t('auth.fields.password')), 'senha-e2e-E-0005');
    await userEvent.click(screen.getByRole('button', { name: t('auth.signIn.submit') }));
    await waitFor(() => {
      expect(router.state.location.href).toBe('/convite');
    });
    expect(sessionStorage.getItem(INVITE_STORAGE_KEY)).toBe(TOKEN);
    await screen.findByRole('heading', { level: 1, name: t('screens.household.accept.title') });
  });

  it('Criar conta keeps next=/convite and continues there after sign-up', async () => {
    let me: Me | null = null;
    const auth = fakeAuth(() => Promise.resolve(me));
    auth.signUp.mockImplementation(() => {
      me = FAKE_ME_NO_HOUSEHOLD;
      return Promise.resolve({ ok: true });
    });
    sessionStorage.setItem(INVITE_STORAGE_KEY, TOKEN);
    const { router } = await setup('/criar-conta?next=%2Fconvite', { auth });
    await userEvent.type(screen.getByLabelText(t('auth.fields.name')), 'Pessoa E');
    await userEvent.type(screen.getByLabelText(t('auth.fields.email')), 'e@example.com');
    await userEvent.type(screen.getByLabelText(t('auth.fields.password')), 'senha-e2e-E-0005');
    await userEvent.click(screen.getByRole('button', { name: t('auth.signUp.submit') }));
    await waitFor(() => {
      expect(router.state.location.href).toBe('/convite');
    });
    expect(sessionStorage.getItem(INVITE_STORAGE_KEY)).toBe(TOKEN);
  });
});

describe('Criar casa (012c AC3)', () => {
  it('layout: h1, optional field, hints, primary button, sign-out; axe clean', async () => {
    await setup('/casa/nova');
    expect(document.title).toBe(`${t('screens.household.create.title')} · Prato`);
    const input = nameInput();
    expect(input).toHaveAttribute('autocomplete', 'off');
    expect(input).not.toBeRequired();
    expect(input).toHaveAccessibleDescription(t('screens.household.create.nameHint'));
    expect(screen.getByText(t('screens.household.create.inviteHint'))).toBeInTheDocument();
    expect(createBtn()).toHaveAttribute('type', 'submit');
    expect(createBtn()).toHaveClass('min-h-11');
    expect(screen.getByRole('button', { name: t('screens.me.account.signOut') })).toBeVisible();
    for (const a of dangerAlerts()) expect(a).toBeEmptyDOMElement();
    expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
  });

  it('201: sends the typed name, refetches me and continues to /eu/casa (replace; 012e AC9)', async () => {
    const { auth, join } = joiningAuth();
    const household = fakeHousehold();
    household.create.mockImplementation(() => {
      join();
      return Promise.resolve({ ok: true });
    });
    const { router } = await setup('/casa/nova', { auth, household, entries: ['/entrar'] });
    const length = router.history.length;
    await userEvent.type(nameInput(), 'Casa Azul');
    await userEvent.click(createBtn());
    await waitFor(() => {
      expect(router.state.location.href).toBe('/eu/casa');
    });
    expect(household.create).toHaveBeenCalledWith('Casa Azul');
    expect(router.history.length).toBe(length);
    await screen.findByRole('heading', { level: 1, name: t('screens.household.home.title') });
  });

  it('a second submit while pending is ignored (aria-disabled, one request)', async () => {
    const household = fakeHousehold();
    let resolve: (r: HouseholdResult) => void = () => undefined;
    household.create.mockImplementation(() => new Promise((r) => (resolve = r)));
    await setup('/casa/nova', { household });
    await userEvent.click(createBtn());
    await userEvent.click(createBtn());
    expect(household.create).toHaveBeenCalledTimes(1);
    expect(createBtn()).toHaveAttribute('aria-disabled', 'true');
    expect(createBtn()).toHaveTextContent(t('screens.household.create.pending'));
    await act(async () => {
      resolve({ ok: false, error: { status: 500, code: undefined } });
      await Promise.resolve();
    });
  });

  it('INVITE_PENDING: danger notice', async () => {
    const household = fakeHousehold({
      ok: false,
      error: { status: 409, code: 'INVITE_PENDING' },
    });
    await setup('/casa/nova', { household });
    await userEvent.click(createBtn());
    await waitFor(() => {
      expect(screen.getByText(t('screens.household.create.errors.invitePending'))).toBeVisible();
    });
    expect(
      screen.getByText(t('screens.household.create.errors.invitePending')).closest('[role]'),
    ).toHaveAttribute('role', 'alert');
    expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
  });

  it('INVALID_HOUSEHOLD_NAME: field error with focus; the name is kept', async () => {
    const household = fakeHousehold({
      ok: false,
      error: { status: 400, code: 'INVALID_HOUSEHOLD_NAME' },
    });
    await setup('/casa/nova', { household });
    await userEvent.type(nameInput(), 'x'.repeat(81));
    await userEvent.click(createBtn());
    await waitFor(() => {
      expect(nameInput()).toHaveFocus();
    });
    expect(nameInput()).toHaveAttribute('aria-invalid', 'true');
    expect(nameInput()).toHaveAccessibleDescription(
      `${t('screens.household.create.errors.nameTooLong')} ${t('screens.household.create.nameHint')}`,
    );
    expect(nameInput()).toHaveValue('x'.repeat(81));
    expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
  });

  it('ALREADY_IN_HOUSEHOLD: refetches me and continues', async () => {
    const { auth, join } = joiningAuth();
    const household = fakeHousehold();
    household.create.mockImplementation(() => {
      join();
      return Promise.resolve({ ok: false, error: { status: 409, code: 'ALREADY_IN_HOUSEHOLD' } });
    });
    const { router } = await setup('/casa/nova', { auth, household });
    await userEvent.click(createBtn());
    await waitFor(() => {
      expect(router.state.location.href).toBe('/eu/casa');
    });
  });

  it.each([
    ['network', 'network' as const],
    ['500', { status: 500, code: undefined }],
    ['503', { status: 503, code: 'X' }],
  ])('%s: generic error; the typed name is kept; a retry sends again', async (_n, error) => {
    const household = fakeHousehold({ ok: false, error });
    await setup('/casa/nova', { household });
    await userEvent.type(nameInput(), 'Casa');
    await userEvent.click(createBtn());
    await waitFor(() => {
      expect(screen.getByText(t('screens.household.create.errors.failed'))).toBeVisible();
    });
    expect(nameInput()).toHaveValue('Casa');
    expect(createBtn()).not.toHaveAttribute('aria-disabled');
    await userEvent.click(createBtn());
    expect(household.create).toHaveBeenCalledTimes(2);
  });

  it('offline: no request, the generic error, the name is kept', async () => {
    const household = fakeHousehold();
    await setup('/casa/nova', { household });
    await userEvent.type(nameInput(), 'Casa');
    act(() => {
      onlineManager.setOnline(false);
    });
    await userEvent.click(createBtn());
    expect(household.create).not.toHaveBeenCalled();
    expect(screen.getByText(t('screens.household.create.errors.failed'))).toBeVisible();
    expect(nameInput()).toHaveValue('Casa');
  });
});

describe('sign-out (012c AC6, P4)', () => {
  it('from Criar casa: clears the Query cache and prato.invite, lands on exactly /entrar', async () => {
    const { auth, signOut } = joiningAuth();
    auth.signOut.mockImplementation(() => {
      signOut();
      return Promise.resolve({ ok: true });
    });
    sessionStorage.setItem(INVITE_STORAGE_KEY, TOKEN);
    sessionStorage.setItem('other', 'kept');
    const { router, queryClient } = await setup('/casa/nova', { auth });
    queryClient.setQueryData(['household'], { secret: 'Pessoa A' });
    await userEvent.click(screen.getByRole('button', { name: t('screens.me.account.signOut') }));
    await waitFor(() => {
      expect(router.state.location.href).toBe('/entrar');
    });
    expect(sessionStorage.getItem(INVITE_STORAGE_KEY)).toBeNull();
    expect(sessionStorage.getItem('other')).toBe('kept');
    expect(queryClient.getQueryData(['household'])).toBeUndefined();
  });

  it('from Eu: also removes prato.invite', async () => {
    const { auth, signOut } = joiningAuth(FAKE_ME);
    auth.signOut.mockImplementation(() => {
      signOut();
      return Promise.resolve({ ok: true });
    });
    sessionStorage.setItem(INVITE_STORAGE_KEY, TOKEN);
    const { router } = await setup('/eu', { auth });
    await userEvent.click(screen.getByRole('button', { name: t('screens.me.account.signOut') }));
    await waitFor(() => {
      expect(router.state.location.href).toBe('/entrar');
    });
    expect(sessionStorage.getItem(INVITE_STORAGE_KEY)).toBeNull();
  });

  it('a failed sign-out keeps the token and shows the alert', async () => {
    const auth = fakeAuth(FAKE_ME_NO_HOUSEHOLD);
    auth.signOut.mockResolvedValue({ ok: false, error: 'network' });
    sessionStorage.setItem(INVITE_STORAGE_KEY, TOKEN);
    const { router } = await setup('/casa/nova', { auth });
    await userEvent.click(screen.getByRole('button', { name: t('screens.me.account.signOut') }));
    await waitFor(() => {
      expect(screen.getByText(t('screens.me.account.signOutFailed'))).toBeVisible();
    });
    expect(router.state.location.pathname).toBe('/casa/nova');
    expect(sessionStorage.getItem(INVITE_STORAGE_KEY)).toBe(TOKEN);
  });
});

describe('Aceitar convite (012c AC7)', () => {
  it('ready: copy, one primary button, nothing sent on load; axe clean', async () => {
    sessionStorage.setItem(INVITE_STORAGE_KEY, TOKEN);
    const household = fakeHousehold();
    await setup('/convite', { household });
    expect(h1()).toHaveTextContent(t('screens.household.accept.title'));
    expect(document.title).toBe(`${t('screens.household.accept.title')} · Prato`);
    expect(screen.getByText(t('screens.household.accept.intro'))).toBeVisible();
    expect(screen.getByText(t('screens.household.accept.privacy'))).toBeVisible();
    expect(joinBtn()).toHaveClass('min-h-11');
    expect(household.acceptInvite).not.toHaveBeenCalled();
    expect(screen.queryByRole('navigation')).toBeNull();
    expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
  });

  it('201: the token goes only in the body, is removed, me is refetched → /eu/casa (replace; 012e AC9)', async () => {
    sessionStorage.setItem(INVITE_STORAGE_KEY, TOKEN);
    const { auth, join } = joiningAuth();
    const household = fakeHousehold();
    household.acceptInvite.mockImplementation(() => {
      join();
      return Promise.resolve({ ok: true });
    });
    const { router, queryClient } = await setup('/convite', { auth, household });
    const length = router.history.length;
    await userEvent.click(joinBtn());
    await waitFor(() => {
      expect(router.state.location.href).toBe('/eu/casa');
    });
    expect(household.acceptInvite).toHaveBeenCalledExactlyOnceWith(TOKEN);
    expect(sessionStorage.getItem(INVITE_STORAGE_KEY)).toBeNull();
    expect(router.history.length).toBe(length);
    const cache = JSON.stringify(
      queryClient
        .getQueryCache()
        .getAll()
        .map((q) => q.state),
    );
    expect(cache).not.toContain(TOKEN);
  });

  it('a double tap sends one request', async () => {
    sessionStorage.setItem(INVITE_STORAGE_KEY, TOKEN);
    const household = fakeHousehold();
    let resolve: (r: HouseholdResult) => void = () => undefined;
    household.acceptInvite.mockImplementation(() => new Promise((r) => (resolve = r)));
    await setup('/convite', { household });
    await userEvent.click(joinBtn());
    await userEvent.click(joinBtn());
    expect(household.acceptInvite).toHaveBeenCalledTimes(1);
    expect(joinBtn()).toHaveAttribute('aria-disabled', 'true');
    await act(async () => {
      resolve({ ok: false, error: 'network' });
      await Promise.resolve();
    });
  });
});

describe('Aceitar convite failures (012c AC8)', () => {
  const invalidText = () => screen.getByText(t('screens.household.accept.invalid'));

  it.each([
    { status: 400, code: 'INVITE_INVALID' },
    { status: 400, code: undefined },
    { status: 400, code: 'ANYTHING' },
  ])('400 %j: token removed, one danger notice + Criar casa link, no resend', async (error) => {
    sessionStorage.setItem(INVITE_STORAGE_KEY, TOKEN);
    const household = fakeHousehold({ ok: false, error });
    await setup('/convite', { household });
    await userEvent.click(joinBtn());
    await waitFor(() => {
      expect(invalidText()).toBeVisible();
    });
    expect(invalidText().closest('[role]')).toHaveAttribute('role', 'alert');
    expect(sessionStorage.getItem(INVITE_STORAGE_KEY)).toBeNull();
    expect(
      screen.getByRole('link', { name: t('screens.household.accept.createHousehold') }),
    ).toHaveAttribute('href', '/casa/nova');
    expect(screen.queryByRole('button', { name: t('screens.household.accept.submit') })).toBeNull();
    expect(household.acceptInvite).toHaveBeenCalledTimes(1);
    expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
  });

  it('no stored token: the same invalid notice, no request', async () => {
    const household = fakeHousehold();
    await setup('/convite', { household });
    expect(invalidText()).toBeVisible();
    expect(household.acceptInvite).not.toHaveBeenCalled();
    expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
  });

  it('household already on load: info notice linking to Hoje, token removed, no request', async () => {
    sessionStorage.setItem(INVITE_STORAGE_KEY, TOKEN);
    const household = fakeHousehold();
    await setup('/convite', { household, auth: fakeAuth(FAKE_ME) });
    const text = screen.getByText(t('screens.household.accept.already'));
    expect(text.closest('[role]')).toHaveAttribute('role', 'status');
    expect(
      screen.getByRole('link', { name: t('screens.household.accept.goToday') }),
    ).toHaveAttribute('href', '/hoje');
    await waitFor(() => {
      expect(sessionStorage.getItem(INVITE_STORAGE_KEY)).toBeNull();
    });
    expect(household.acceptInvite).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: t('screens.household.accept.submit') })).toBeNull();
    expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
  });

  it('409 ALREADY_IN_HOUSEHOLD: token removed, info notice', async () => {
    sessionStorage.setItem(INVITE_STORAGE_KEY, TOKEN);
    const household = fakeHousehold({
      ok: false,
      error: { status: 409, code: 'ALREADY_IN_HOUSEHOLD' },
    });
    await setup('/convite', { household });
    await userEvent.click(joinBtn());
    await waitFor(() => {
      expect(screen.getByText(t('screens.household.accept.already'))).toBeVisible();
    });
    expect(sessionStorage.getItem(INVITE_STORAGE_KEY)).toBeNull();
  });

  it.each([
    ['network', 'network' as const],
    ['500', { status: 500, code: undefined }],
    ['503', { status: 503, code: 'X' }],
  ])('%s: token kept, retry copy, the button works again', async (_n, error) => {
    sessionStorage.setItem(INVITE_STORAGE_KEY, TOKEN);
    const household = fakeHousehold({ ok: false, error });
    await setup('/convite', { household });
    await userEvent.click(joinBtn());
    await waitFor(() => {
      expect(screen.getByText(t('screens.household.accept.failed'))).toBeVisible();
    });
    expect(sessionStorage.getItem(INVITE_STORAGE_KEY)).toBe(TOKEN);
    expect(joinBtn()).not.toHaveAttribute('aria-disabled');
    await userEvent.click(joinBtn());
    expect(household.acceptInvite).toHaveBeenCalledTimes(2);
  });

  it('offline: no request, token kept, retry copy', async () => {
    sessionStorage.setItem(INVITE_STORAGE_KEY, TOKEN);
    const household = fakeHousehold();
    await setup('/convite', { household });
    act(() => {
      onlineManager.setOnline(false);
    });
    await userEvent.click(joinBtn());
    expect(household.acceptInvite).not.toHaveBeenCalled();
    expect(screen.getByText(t('screens.household.accept.failed'))).toBeVisible();
    expect(sessionStorage.getItem(INVITE_STORAGE_KEY)).toBe(TOKEN);
  });
});

describe('same-document invite loads (012c AC4, AC8; review S1, N2)', () => {
  const push = async (router: Awaited<ReturnType<typeof setup>>['router'], href: string) => {
    await act(async () => {
      router.history.push(href);
      await router.load();
    });
  };

  it('a new token after the invalid state shows the ready state', async () => {
    const household = fakeHousehold();
    const { router } = await setup('/convite', { household });
    expect(screen.getByText(t('screens.household.accept.invalid'))).toBeVisible();
    await push(router, `/convite#${TOKEN}`);
    await waitFor(() => {
      expect(joinBtn()).toBeVisible();
    });
    expect(router.state.location.href).toBe('/convite');
    expect(sessionStorage.getItem(INVITE_STORAGE_KEY)).toBe(TOKEN);
    expect(household.acceptInvite).not.toHaveBeenCalled();
  });

  it('a new token after the already state (409) shows the ready state', async () => {
    sessionStorage.setItem(INVITE_STORAGE_KEY, TOKEN);
    const household = fakeHousehold({
      ok: false,
      error: { status: 409, code: 'ALREADY_IN_HOUSEHOLD' },
    });
    const { router } = await setup('/convite', { household });
    await userEvent.click(joinBtn());
    await screen.findByText(t('screens.household.accept.already'));
    const next = 'zyxwvutsrqponmlkjihgfedcbaZYXWVUTSRQPONMLKJIHGFEDCBA'.slice(0, 43);
    await push(router, `/convite#${next}`);
    await waitFor(() => {
      expect(joinBtn()).toBeVisible();
    });
    expect(sessionStorage.getItem(INVITE_STORAGE_KEY)).toBe(next);
  });

  it('the already state (member) clears a newly captured token', async () => {
    const { router } = await setup('/convite', { auth: fakeAuth(FAKE_ME) });
    await screen.findByText(t('screens.household.accept.already'));
    await push(router, `/convite#${TOKEN}`);
    await waitFor(() => {
      expect(sessionStorage.getItem(INVITE_STORAGE_KEY)).toBeNull();
    });
    expect(screen.getByText(t('screens.household.accept.already'))).toBeVisible();
    expect(screen.queryByRole('button', { name: t('screens.household.accept.submit') })).toBeNull();
  });

  it.each(['/Convite', '/convite/', '/CONVITE/'])(
    '%s#<t> is captured and stripped before any request',
    async (path) => {
      const auth = fakeAuth(null);
      const seen: (string | null)[] = [];
      auth.getMe.mockImplementation(() => {
        seen.push(sessionStorage.getItem(INVITE_STORAGE_KEY));
        return Promise.resolve(null);
      });
      const { router } = await setup(`${path}#${TOKEN}`, { auth });
      expect(seen.every((v) => v === TOKEN)).toBe(true);
      expect(router.state.location.href).toBe('/entrar?next=%2Fconvite');
      expect(router.state.location.href).not.toContain(TOKEN);
    },
  );

  it.each(['/Convite', '/convite/'])('signed in: %s#<t> ends on /convite, ready', async (path) => {
    const { router } = await setup(`${path}#${TOKEN}`);
    expect(router.state.location.href).toBe('/convite');
    expect(joinBtn()).toBeVisible();
    expect(sessionStorage.getItem(INVITE_STORAGE_KEY)).toBe(TOKEN);
  });
});

describe('focus after a join tap (012c AC8; review S1)', () => {
  it.each([
    ['400', { status: 400, code: 'INVITE_INVALID' }],
    ['409', { status: 409, code: 'ALREADY_IN_HOUSEHOLD' }],
  ])('%s: focus moves to the h1', async (_n, error) => {
    sessionStorage.setItem(INVITE_STORAGE_KEY, TOKEN);
    await setup('/convite', { household: fakeHousehold({ ok: false, error }) });
    await userEvent.click(joinBtn());
    await waitFor(() => {
      expect(
        screen.queryByRole('button', { name: t('screens.household.accept.submit') }),
      ).toBeNull();
    });
    expect(document.activeElement).toBe(h1());
  });
});

describe('me refetch fails after a successful POST (review S2)', () => {
  function failingRefetch() {
    let current: Me | null = FAKE_ME_NO_HOUSEHOLD;
    let failing = false;
    const auth = fakeAuth(() =>
      failing ? Promise.reject(new Error('boom')) : Promise.resolve(current),
    );
    return {
      auth,
      join: () => {
        current = { ...FAKE_ME_NO_HOUSEHOLD, household: FAKE_HOUSEHOLD };
        failing = true;
      },
      recover: () => {
        failing = false;
      },
    };
  }

  it('Aceitar convite: neutral retry notice; retry refetches only and continues', async () => {
    sessionStorage.setItem(INVITE_STORAGE_KEY, TOKEN);
    const { auth, join, recover } = failingRefetch();
    const household = fakeHousehold();
    household.acceptInvite.mockImplementation(() => {
      join();
      return Promise.resolve({ ok: true });
    });
    const { router } = await setup('/convite', { auth, household });
    await userEvent.click(joinBtn());
    const notice = await screen.findByText(t('screens.household.refreshFailed'));
    expect(notice.closest('[role]')).toHaveAttribute('role', 'status');
    expect(router.state.location.pathname).toBe('/convite');
    expect(screen.queryByRole('button', { name: t('screens.household.accept.submit') })).toBeNull();
    expect(screen.queryByText(t('screens.household.accept.failed'))).toBeNull();
    expect(sessionStorage.getItem(INVITE_STORAGE_KEY)).toBeNull();
    recover();
    await userEvent.click(screen.getByRole('button', { name: t('states.error.retry') }));
    await waitFor(() => {
      expect(router.state.location.href).toBe('/eu/casa');
    });
    expect(household.acceptInvite).toHaveBeenCalledTimes(1);
  });

  it('Criar casa: neutral retry notice, no failure copy; retry refetches only', async () => {
    const { auth, join, recover } = failingRefetch();
    const household = fakeHousehold();
    household.create.mockImplementation(() => {
      join();
      return Promise.resolve({ ok: true });
    });
    const { router } = await setup('/casa/nova', { auth, household });
    await userEvent.click(createBtn());
    await screen.findByText(t('screens.household.refreshFailed'));
    expect(router.state.location.pathname).toBe('/casa/nova');
    expect(screen.queryByText(t('screens.household.create.errors.failed'))).toBeNull();
    recover();
    await userEvent.click(screen.getByRole('button', { name: t('states.error.retry') }));
    await waitFor(() => {
      expect(router.state.location.href).toBe('/eu/casa');
    });
    expect(household.create).toHaveBeenCalledTimes(1);
  });
});

describe('session watch and the invite token (review N2, N3)', () => {
  it('another user on the same device: the stored token is dropped', async () => {
    let me: Me | null = FAKE_ME_NO_HOUSEHOLD;
    const auth = fakeAuth(() => Promise.resolve(me));
    const { queryClient } = await setup('/casa/nova', { auth });
    sessionStorage.setItem(INVITE_STORAGE_KEY, TOKEN);
    me = { ...FAKE_ME_NO_HOUSEHOLD, userId: 'u-other' };
    await act(async () => {
      await queryClient.refetchQueries({ queryKey: ['me'] });
    });
    await waitFor(() => {
      expect(sessionStorage.getItem(INVITE_STORAGE_KEY)).toBeNull();
    });
  });

  it('signed out then signing in keeps the token (AC5 continuation)', async () => {
    let me: Me | null = FAKE_ME_NO_HOUSEHOLD;
    const auth = fakeAuth(() => Promise.resolve(me));
    const { queryClient, router } = await setup('/casa/nova', { auth });
    sessionStorage.setItem(INVITE_STORAGE_KEY, TOKEN);
    me = null;
    await act(async () => {
      await queryClient.refetchQueries({ queryKey: ['me'] });
    });
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/entrar');
    });
    me = { ...FAKE_ME_NO_HOUSEHOLD, userId: 'u-other' };
    await act(async () => {
      await queryClient.refetchQueries({ queryKey: ['me'] });
    });
    expect(sessionStorage.getItem(INVITE_STORAGE_KEY)).toBe(TOKEN);
  });

  it('a session end never carries a fragment into next', async () => {
    let me: Me | null = FAKE_ME_NO_HOUSEHOLD;
    const auth = fakeAuth(() => Promise.resolve(me));
    const { queryClient, router } = await setup('/casa/nova#anything', { auth });
    me = null;
    await act(async () => {
      await queryClient.refetchQueries({ queryKey: ['me'] });
    });
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/entrar');
    });
    expect(router.state.location.searchStr).toBe('?next=%2Fcasa%2Fnova');
  });
});
