import { QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuthApi, ConsentInfoResult } from '@/auth/api';
import { NetworkError } from '@/auth/api';
import { t } from '@/i18n';
import { createQueryClient } from '@/lib/query-client';
import { leavePage } from '@/lib/location';
import { createAppRouter } from '@/router';
import { FAKE_CALLBACK, FAKE_ME, fakeAuth } from '@/test/fake-auth';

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
    expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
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
  it('claude.ai: known name, redirect host, copy, two buttons, no nav; axe clean', async () => {
    const auth = fakeAuth(FAKE_ME);
    await setup(`/autorizar?${SIGNED}`, auth);
    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent(t('oauth.title'));
    expect(document.title).toBe(`${t('oauth.title')} · Prato`);
    expect(screen.getByRole('heading', { level: 1 })).toHaveFocus();
    expect(auth.consentInfo).toHaveBeenCalledWith(SIGNED);
    const known = screen.getByText(t('oauth.knownClient'));
    expect(known.tagName).toBe('STRONG');
    expect(known.closest('p')).toHaveTextContent(
      t('oauth.requestFrom', { host: t('oauth.knownClient') }),
    );
    expect(screen.queryByText(/Identifica-se/)).toBeNull();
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

  it('unknown client: host, «name» and the loopback warning', async () => {
    await setup(
      `/autorizar?${SIGNED}`,
      withInfo({
        kind: 'ok',
        info: {
          client: { host: '127.0.0.1', name: 'Inspector de teste', known: false },
          redirectHost: '127.0.0.1:51234',
          loopback: true,
        },
      }),
    );
    expect(await screen.findByText('127.0.0.1')).toBeInTheDocument();
    expect(
      screen.getByText(t('oauth.identifiesAs', { name: 'Inspector de teste' })),
    ).toBeInTheDocument();
    expect(
      screen.getByText(t('oauth.redirectTo', { host: '127.0.0.1:51234' })),
    ).toBeInTheDocument();
    expect(screen.getByText(t('oauth.loopback'))).toBeInTheDocument();
    expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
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
    expect(auth.consent).toHaveBeenCalledWith(true);
    expect(leavePage).toHaveBeenCalledWith(FAKE_CALLBACK);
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
    expect(auth.consent).toHaveBeenCalledWith(false);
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
