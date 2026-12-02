import { QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuthApi, ConsentInfoResult, Me } from '@/auth/api';
import { NetworkError } from '@/auth/api';
import { t } from '@/i18n';
import { createQueryClient } from '@/lib/query-client';
import { leavePage } from '@/lib/location';
import { createAppRouter } from '@/router';
import { FAKE_CALLBACK, FAKE_ME, fakeAuth } from '@/test/fake-auth';

const PERSON_B: Me = { userId: 'u-b', name: 'Pessoa B', email: 'b@example.com', household: null };

vi.mock('@/lib/location', () => ({ leavePage: vi.fn() }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  onlineManager.setOnline(true);
});

const axeOpts = { rules: { 'color-contrast': { enabled: false } } };

/** A synthetic signed query (the server verifies it; the fake does not). */
const SIGNED =
  'response_type=code&client_id=x&redirect_uri=y&scope=prato&exp=1&ba_param=client_id&sig=abc';

async function setup(path: string, auth: AuthApi) {
  const queryClient = createQueryClient();
  const router = createAppRouter({
    history: createMemoryHistory({ initialEntries: [path] }),
    queryClient,
    auth,
  });
  await router.load();
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { router };
}

function withInfo(result: ConsentInfoResult | (() => Promise<ConsentInfoResult>)) {
  const auth = fakeAuth(FAKE_ME);
  auth.consentInfo.mockImplementation(
    typeof result === 'function' ? result : () => Promise.resolve(result),
  );
  return auth;
}

const allow = () => screen.getByRole('button', { name: t('oauth.allow') });
const deny = () => screen.getByRole('button', { name: t('oauth.deny') });

describe('Autorizar: invalid requests', () => {
  it.each([
    '/autorizar',
    '/autorizar?error=invalid_client',
    '/autorizar?error=invalid_redirect&error_description=raw+text',
  ])('%s shows the invalid state without asking the server', async (path) => {
    const auth = fakeAuth(FAKE_ME);
    await setup(path, auth);
    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent(
      t('oauth.invalid.title'),
    );
    expect(screen.getByText(t('oauth.invalid.body'))).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1 })).toHaveFocus();
    expect(document.body).not.toHaveTextContent('raw text');
    expect(document.body).not.toHaveTextContent('invalid_');
    expect(auth.consentInfo).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: t('oauth.allow') })).toBeNull();
    expect(screen.queryByText(t('oauth.unavailable.body'))).toBeNull();
    const home = screen.getByRole('link', { name: t('oauth.goToApp') });
    expect(home).toHaveAttribute('href', '/hoje');
    expect(home).toHaveClass('min-h-11');
    expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
  });

  it.each([
    '/autorizar?error=temporarily_unavailable',
    '/autorizar?error=temporarily_unavailable&error_description=raw+text',
  ])('%s shows the unavailable state (warning, not invalid)', async (path) => {
    const auth = fakeAuth(FAKE_ME);
    await setup(path, auth);
    const h1 = await screen.findByRole('heading', { level: 1 });
    expect(h1).toHaveTextContent(t('oauth.unavailable.title'));
    expect(h1).toHaveFocus();
    const body = screen.getByText(t('oauth.unavailable.body'));
    expect(body.closest('[data-tone]')).toHaveAttribute('data-tone', 'warning');
    expect(screen.queryByText(t('oauth.invalid.body'))).toBeNull();
    expect(document.body).not.toHaveTextContent('raw text');
    expect(document.body).not.toHaveTextContent('temporarily');
    expect(screen.getByRole('link', { name: t('oauth.goToApp') })).toHaveAttribute('href', '/hoje');
    expect(auth.consentInfo).not.toHaveBeenCalled();
    expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
  });

  it('"Ir para o Prato" leaves the dead end for the app', async () => {
    const { router } = await setup('/autorizar?error=invalid_client', fakeAuth(FAKE_ME));
    await userEvent.click(await screen.findByRole('link', { name: t('oauth.goToApp') }));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/hoje');
    });
  });

  it('a real signed query (repeated ba_param, +, digits, base64 sig) reaches the server unchanged', async () => {
    const real =
      'response_type=code&scope=prato+offline_access&state=1e3&client_id=abc&exp=1796214169' +
      '&ba_param=client_id&ba_param=exp&ba_param=scope&ba_param=state&sig=a%2Bb%2Fc%3D';
    const auth = fakeAuth(FAKE_ME);
    const { router } = await setup(`/autorizar?${real}`, auth);
    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent(t('oauth.title'));
    expect(auth.consentInfo).toHaveBeenCalledWith(real);
    expect(router.state.location.searchStr).toBe(`?${real}`);
  });

  it('a 400 from consent-info shows the invalid state', async () => {
    await setup(`/autorizar?${SIGNED}`, withInfo({ kind: 'invalid' }));
    expect(await screen.findByText(t('oauth.invalid.body'))).toBeInTheDocument();
  });
});

describe('Autorizar: the request', () => {
  it('claude.ai: label, redirect host, own name, copy, two buttons, no nav; axe clean', async () => {
    const auth = fakeAuth(FAKE_ME);
    await setup(`/autorizar?${SIGNED}`, auth);
    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent(t('oauth.title'));
    expect(document.title).toBe(`${t('oauth.title')} · Prato`);
    expect(screen.getByRole('heading', { level: 1 })).toHaveFocus();
    expect(auth.consentInfo).toHaveBeenCalledWith(SIGNED);
    const known = screen.getByText(t('oauth.client.claude'));
    expect(known.tagName).toBe('STRONG');
    expect(known.closest('p')).toHaveTextContent(
      t('oauth.requestFrom', { host: t('oauth.client.claude') }),
    );
    // S1: whose account is being connected; own name only, never the email.
    expect(screen.getByText(t('oauth.signedInAs', { name: FAKE_ME.name }))).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(FAKE_ME.email);
    const notYou = screen.getByRole('button', { name: t('oauth.notYou') });
    expect(notYou).toHaveClass('min-h-11');
    for (const text of [
      t('oauth.redirectTo', { host: 'claude.ai' }),
      t('oauth.access'),
      t('oauth.privacy'),
      t('oauth.onlyYou'),
      t('oauth.footnote'),
    ]) {
      expect(screen.getByText(text)).toBeInTheDocument();
    }
    expect(screen.queryByText(t('oauth.loopback'))).toBeNull();
    for (const b of [allow(), deny()]) {
      expect(b).toHaveClass('min-h-11');
      expect(b).toHaveAttribute('type', 'button');
    }
    expect(document.querySelector('form')).toBeNull();
    expect(screen.queryByRole('navigation')).toBeNull();
    expect(screen.queryByRole('img')).toBeNull();
    expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
  });

  it('unverified client: fixed label, redirect host and the loopback warning', async () => {
    await setup(
      `/autorizar?${SIGNED}`,
      withInfo({
        kind: 'ok',
        info: { client: 'unverified', redirectHost: '127.0.0.1:51234', loopback: true },
      }),
    );
    const label = await screen.findByText(t('oauth.client.unverified'));
    expect(label.tagName).toBe('STRONG');
    expect(screen.queryByText(t('oauth.client.claude'))).toBeNull();
    expect(
      screen.getByText(t('oauth.redirectTo', { host: '127.0.0.1:51234' })),
    ).toBeInTheDocument();
    expect(screen.getByText(t('oauth.loopback'))).toBeInTheDocument();
    expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
  });

  it('pinned Claude id with a loopback redirect: the local label, never the web one', async () => {
    await setup(
      `/autorizar?${SIGNED}`,
      withInfo({
        kind: 'ok',
        info: { client: 'claudeLocal', redirectHost: 'localhost:33418', loopback: true },
      }),
    );
    expect(await screen.findByText(t('oauth.client.claudeLocal'))).toBeInTheDocument();
    expect(screen.queryByText(t('oauth.client.claude'))).toBeNull();
    expect(screen.getByText(t('oauth.loopback'))).toBeInTheDocument();
  });

  it('signed out per /api/me: continues through Entrar with the same signed query', async () => {
    const auth = fakeAuth(null);
    const { router } = await setup(`/autorizar?${SIGNED}`, auth);
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/entrar');
    });
    expect(router.state.location.searchStr).toBe(`?${SIGNED}`);
  });

  it('signed out: continues through Entrar with the same signed query', async () => {
    const { router } = await setup(`/autorizar?${SIGNED}`, withInfo({ kind: 'signedOut' }));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/entrar');
    });
    expect(router.state.location.searchStr).toBe(`?${SIGNED}`);
  });

  it('an unexpected failure shows the error state, and retry asks again', async () => {
    const auth = fakeAuth(FAKE_ME);
    auth.consentInfo.mockRejectedValueOnce(new NetworkError());
    await setup(`/autorizar?${SIGNED}`, auth);
    await userEvent.click(await screen.findByRole('button', { name: t('states.error.retry') }));
    expect(await screen.findByRole('button', { name: t('oauth.allow') })).toBeInTheDocument();
    expect(auth.consentInfo).toHaveBeenCalledTimes(2);
  });
});

describe('Autorizar: the answer', () => {
  it('Permitir sends accept and follows the returned URL; the buttons stay locked', async () => {
    const auth = fakeAuth(FAKE_ME);
    await setup(`/autorizar?${SIGNED}`, auth);
    await userEvent.click(await screen.findByRole('button', { name: t('oauth.allow') }));
    expect(auth.consent).toHaveBeenCalledWith(true, SIGNED, FAKE_ME.userId);
    expect(leavePage).toHaveBeenCalledWith(FAKE_CALLBACK);
    expect(screen.getByText(t('oauth.pending'))).toBeVisible();
    expect(allow()).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(allow());
    expect(auth.consent).toHaveBeenCalledTimes(1);
  });

  it('Recusar sends accept:false and follows the access_denied URL', async () => {
    const auth = fakeAuth(FAKE_ME);
    const denied = 'https://claude.ai/api/mcp/auth_callback?error=access_denied&state=estado-1';
    auth.consent.mockResolvedValueOnce({ ok: true, redirect: denied });
    await setup(`/autorizar?${SIGNED}`, auth);
    await userEvent.click(await screen.findByRole('button', { name: t('oauth.deny') }));
    expect(auth.consent).toHaveBeenCalledWith(false, SIGNED, FAKE_ME.userId);
    expect(leavePage).toHaveBeenCalledWith(denied);
  });

  it.each([
    [{ status: 429 }, 'oauth.errors.rateLimited'],
    ['network', 'oauth.errors.offline'],
    [{ status: 500 }, 'oauth.errors.generic'],
    [{ status: 0 }, 'oauth.errors.generic'],
  ] as const)('consent error %o shows %s and unlocks', async (error, key) => {
    const auth = fakeAuth(FAKE_ME);
    auth.consent.mockResolvedValueOnce({ ok: false, error });
    await setup(`/autorizar?${SIGNED}`, auth);
    await userEvent.click(await screen.findByRole('button', { name: t('oauth.allow') }));
    expect(await screen.findByRole('alert')).toHaveTextContent(t(key));
    expect(allow()).not.toHaveAttribute('aria-disabled');
    expect(leavePage).not.toHaveBeenCalled();
  });

  it('a 400 from consent (expired query) shows the invalid state', async () => {
    const auth = fakeAuth(FAKE_ME);
    auth.consent.mockResolvedValueOnce({ ok: false, error: { status: 400 } });
    await setup(`/autorizar?${SIGNED}`, auth);
    await userEvent.click(await screen.findByRole('button', { name: t('oauth.allow') }));
    expect(await screen.findByText(t('oauth.invalid.body'))).toBeInTheDocument();
  });

  it('a 401 from consent (session ended) continues through Entrar with the same query', async () => {
    const auth = fakeAuth(FAKE_ME);
    auth.consent.mockResolvedValueOnce({ ok: false, error: { status: 401 } });
    const { router } = await setup(`/autorizar?${SIGNED}`, auth);
    await userEvent.click(await screen.findByRole('button', { name: t('oauth.allow') }));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/entrar');
    });
    expect(router.state.location.searchStr).toBe(`?${SIGNED}`);
    expect(screen.queryByText(t('oauth.invalid.body'))).toBeNull();
    expect(leavePage).not.toHaveBeenCalled();
  });

  it('offline: no request, the offline copy', async () => {
    const auth = fakeAuth(FAKE_ME);
    await setup(`/autorizar?${SIGNED}`, auth);
    const button = await screen.findByRole('button', { name: t('oauth.allow') });
    onlineManager.setOnline(false);
    await userEvent.click(button);
    expect(await screen.findByRole('alert')).toHaveTextContent(t('oauth.errors.offline'));
    expect(auth.consent).not.toHaveBeenCalled();
  });
});

describe('Autorizar: whose account (S1, shared device)', () => {
  it('the server answers 409 (session changed after the check): the new name is shown, no leaving', async () => {
    const auth = fakeAuth(FAKE_ME);
    await setup(`/autorizar?${SIGNED}`, auth);
    const button = await screen.findByRole('button', { name: t('oauth.allow') });
    auth.consent.mockResolvedValueOnce({
      ok: false,
      error: { status: 409, code: 'CONSENT_USER_MISMATCH' },
    });
    auth.getMe.mockResolvedValueOnce(FAKE_ME).mockResolvedValueOnce(PERSON_B);
    await userEvent.click(button);
    expect(await screen.findByRole('alert')).toHaveTextContent(t('oauth.accountChanged'));
    expect(
      await screen.findByText(t('oauth.signedInAs', { name: PERSON_B.name })),
    ).toBeInTheDocument();
    expect(auth.consent).toHaveBeenCalledWith(true, SIGNED, FAKE_ME.userId);
    expect(leavePage).not.toHaveBeenCalled();
  });

  it('the person changed between render and Permitir: no consent, the new name is shown', async () => {
    const auth = fakeAuth(FAKE_ME);
    await setup(`/autorizar?${SIGNED}`, auth);
    const button = await screen.findByRole('button', { name: t('oauth.allow') });
    expect(screen.getByText(t('oauth.signedInAs', { name: FAKE_ME.name }))).toBeInTheDocument();
    auth.getMe.mockResolvedValue(PERSON_B);
    await userEvent.click(button);
    expect(await screen.findByRole('alert')).toHaveTextContent(t('oauth.accountChanged'));
    expect(
      await screen.findByText(t('oauth.signedInAs', { name: PERSON_B.name })),
    ).toBeInTheDocument();
    expect(auth.consent).not.toHaveBeenCalled();
    expect(leavePage).not.toHaveBeenCalled();
    expect(allow()).not.toHaveAttribute('aria-disabled');
    // A deliberate second tap now consents for the person on screen.
    await userEvent.click(allow());
    expect(auth.consent).toHaveBeenCalledWith(true, SIGNED, PERSON_B.userId);
  });

  it('the session ended between render and Recusar: no consent, Entrar with the same query', async () => {
    const auth = fakeAuth(FAKE_ME);
    const { router } = await setup(`/autorizar?${SIGNED}`, auth);
    const button = await screen.findByRole('button', { name: t('oauth.deny') });
    auth.getMe.mockResolvedValue(null);
    await userEvent.click(button);
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/entrar');
    });
    expect(router.state.location.searchStr).toBe(`?${SIGNED}`);
    expect(auth.consent).not.toHaveBeenCalled();
  });

  it('the re-check fails offline: no consent, the offline copy', async () => {
    const auth = fakeAuth(FAKE_ME);
    await setup(`/autorizar?${SIGNED}`, auth);
    const button = await screen.findByRole('button', { name: t('oauth.allow') });
    auth.getMe.mockRejectedValue(new NetworkError());
    await userEvent.click(button);
    expect(await screen.findByRole('alert')).toHaveTextContent(t('oauth.errors.offline'));
    expect(auth.consent).not.toHaveBeenCalled();
  });

  it('"Não és tu?" signs out and returns to Entrar with the same signed query', async () => {
    const auth = fakeAuth(FAKE_ME);
    const { router } = await setup(`/autorizar?${SIGNED}`, auth);
    const notYou = await screen.findByRole('button', { name: t('oauth.notYou') });
    auth.getMe.mockResolvedValue(null);
    await userEvent.click(notYou);
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/entrar');
    });
    expect(auth.signOut).toHaveBeenCalledTimes(1);
    expect(router.state.location.searchStr).toBe(`?${SIGNED}`);
    expect(auth.consent).not.toHaveBeenCalled();
    expect(
      await screen.findByRole('heading', { level: 1, name: t('auth.signIn.title') }),
    ).toBeInTheDocument();
  });

  it('"Não és tu?" when sign-out fails: stays, shows the error, no consent', async () => {
    const auth = fakeAuth(FAKE_ME);
    auth.signOut.mockResolvedValueOnce({ ok: false, error: { status: 500 } });
    const { router } = await setup(`/autorizar?${SIGNED}`, auth);
    await userEvent.click(await screen.findByRole('button', { name: t('oauth.notYou') }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      t('screens.me.account.signOutFailed'),
    );
    expect(router.state.location.pathname).toBe('/autorizar');
    expect(allow()).not.toHaveAttribute('aria-disabled');
  });
});
