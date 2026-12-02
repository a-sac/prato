import { QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { t } from '@/i18n';
import { createQueryClient } from '@/lib/query-client';
import { leavePage } from '@/lib/location';
import { createAppRouter } from '@/router';
import { FAKE_ME, fakeAuth } from '@/test/fake-auth';
import type { AuthApi, AuthResult } from './api.ts';

vi.mock('@/lib/location', () => ({ leavePage: vi.fn() }));

afterEach(() => {
  cleanup();
  vi.mocked(leavePage).mockClear();
  vi.restoreAllMocks();
  onlineManager.setOnline(true);
  localStorage.clear();
  sessionStorage.clear();
});

const axeOpts = { rules: { 'color-contrast': { enabled: false } } };

async function setup(path: string, auth: AuthApi = fakeAuth(null)) {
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
  await screen.findByRole('heading', { level: 1 });
  return { router, queryClient };
}

const emailInput = () => screen.getByLabelText(t('auth.fields.email'));
const passwordInput = () => screen.getByLabelText(t('auth.fields.password'));
const toggle = () => screen.getByRole('button', { name: t('auth.password.show') });
const submitBtn = () =>
  screen.getByRole('button', {
    name: new RegExp(`^(${t('auth.signIn.submit')}|${t('auth.signIn.pending')})$`),
  });

async function fill(email: string, password: string) {
  if (email) await userEvent.type(emailInput(), email);
  if (password) await userEvent.type(passwordInput(), password);
}

describe('Entrar: signed in (AC4)', () => {
  it.each([
    ['/entrar?next=%2Fcompras', '/compras'],
    ['/entrar', '/hoje'],
    ['/entrar?next=https%3A%2F%2Fevil.example%2F', '/hoje'],
    ['/entrar?next=%2F%5Cevil.example', '/hoje'],
    ['/entrar?next=%2Fentrar', '/hoje'],
  ])('%s → %s (replace)', async (from, to) => {
    const { router } = await setup(from, fakeAuth(FAKE_ME));
    expect(router.state.location.href).toBe(to);
    expect(router.history.length).toBe(1);
  });

  it('when /api/me fails, the form still renders', async () => {
    const { router } = await setup(
      '/entrar',
      fakeAuth(() => Promise.reject(new Error('x'))),
    );
    expect(router.state.location.pathname).toBe('/entrar');
    expect(emailInput()).toBeInTheDocument();
  });
});

describe('Entrar form (AC5)', () => {
  it('layout, title, attributes; axe clean', async () => {
    await setup('/entrar');
    expect(document.title).toBe(`${t('auth.signIn.title')} · Prato`);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(t('auth.signIn.title'));
    expect(screen.getByRole('banner')).toHaveTextContent(t('app.name'));
    expect(document.querySelectorAll('main#conteudo')).toHaveLength(1);
    expect(screen.queryByRole('navigation')).toBeNull();
    const form = document.querySelector('form');
    expect(form).toHaveAttribute('method', 'post');
    expect(form).toHaveAttribute('novalidate');
    expect(form).not.toHaveAttribute('action');
    const email = emailInput();
    for (const [k, v] of Object.entries({
      type: 'email',
      name: 'email',
      autocomplete: 'username',
      autocapitalize: 'none',
      autocorrect: 'off',
      spellcheck: 'false',
    })) {
      expect(email).toHaveAttribute(k, v);
    }
    const pw = passwordInput();
    for (const [k, v] of Object.entries({
      type: 'password',
      name: 'password',
      autocomplete: 'current-password',
      autocapitalize: 'none',
      autocorrect: 'off',
      spellcheck: 'false',
    })) {
      expect(pw).toHaveAttribute(k, v);
    }
    expect(pw).not.toHaveAttribute('maxlength');
    expect(screen.getByText(t('auth.signIn.forgot'))).toBeInTheDocument();
    // 011d: the Criar conta link, after the form.
    expect(screen.getByText(t('auth.signIn.noAccount'))).toBeInTheDocument();
    expect(screen.getByRole('link', { name: t('auth.signUp.title') })).toHaveAttribute(
      'href',
      '/criar-conta',
    );
    expect(screen.getByRole('alert')).toBeEmptyDOMElement();
    expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
  });

  it('show/hide toggle: pressed state, controls, keeps value and focus, icon hidden', async () => {
    await setup('/entrar');
    const pw = passwordInput();
    await userEvent.type(pw, 'segredo 1');
    const btn = toggle();
    expect(btn).toHaveAttribute('type', 'button');
    expect(btn).toHaveAttribute('aria-pressed', 'false');
    expect(btn).toHaveAttribute('aria-controls', pw.id);
    expect(btn).toHaveClass('min-h-11', 'min-w-11');
    expect(btn.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
    btn.focus();
    await userEvent.keyboard('{Enter}');
    expect(pw).toHaveAttribute('type', 'text');
    expect(btn).toHaveAttribute('aria-pressed', 'true');
    expect(btn).toHaveFocus();
    expect(pw).toHaveValue('segredo 1');
    expect(btn).toHaveAccessibleName(t('auth.password.show'));
    await userEvent.keyboard(' ');
    expect(pw).toHaveAttribute('type', 'password');
    expect(pw).toHaveValue('segredo 1');
  });

  it('the toggle resets to password on submit', async () => {
    let resolve: (r: AuthResult) => void = () => undefined;
    const auth = fakeAuth(null);
    auth.signIn.mockImplementation(() => new Promise((r) => (resolve = r)));
    await setup('/entrar', auth);
    await fill('a@example.com', 'pw');
    await userEvent.click(toggle());
    expect(passwordInput()).toHaveAttribute('type', 'text');
    const types: string[] = [];
    document.querySelector('form')?.addEventListener('submit', () => {
      types.push(passwordInput().getAttribute('type') ?? '');
    });
    await userEvent.click(submitBtn());
    // Already `password` when the submit event reaches listeners (password managers).
    expect(types).toEqual(['password']);
    expect(passwordInput()).toHaveAttribute('type', 'password');
    expect(toggle()).toHaveAttribute('aria-pressed', 'false');
    await act(async () => {
      resolve({ ok: false, error: { status: 401, code: 'INVALID_EMAIL_OR_PASSWORD' } });
      await Promise.resolve();
    });
  });

  it('the toggle resets to password on unmount', async () => {
    const { router } = await setup('/entrar', fakeAuth(null));
    const pw = passwordInput();
    await userEvent.click(toggle());
    expect(pw).toHaveAttribute('type', 'text');
    await act(async () => {
      await router.navigate({ href: '/qualquer/rota' });
    });
    expect(screen.queryByLabelText(t('auth.fields.password'))).toBeNull();
    expect(pw).toHaveAttribute('type', 'password');
  });

  it('tab order: skip link → email → password → toggle → Entrar; Enter submits', async () => {
    const auth = fakeAuth(null);
    await setup('/entrar', auth);
    const order = [
      screen.getByRole('link', { name: t('shell.skipToContent') }),
      emailInput(),
      passwordInput(),
      toggle(),
      submitBtn(),
    ];
    for (const el of order) {
      await userEvent.tab();
      expect(el).toHaveFocus();
    }
    emailInput().focus();
    await userEvent.keyboard('a@example.com');
    passwordInput().focus();
    await userEvent.keyboard('pw{Enter}');
    await waitFor(() => {
      expect(auth.signIn).toHaveBeenCalledTimes(1);
    });
  });
});

describe('Entrar submit (AC6)', () => {
  it.each([
    ['', '', 'auth.fields.errors.emailRequired', 'auth.fields.errors.passwordRequired', 'email'],
    ['nope', 'pw', 'auth.fields.errors.emailInvalid', null, 'email'],
    ['a@b', 'pw', 'auth.fields.errors.emailInvalid', null, 'email'],
    ['a@example.com', '', null, 'auth.fields.errors.passwordRequired', 'password'],
  ] as const)('client checks %j/%j: errors, focus, no request', async (e, p, ek, pk, first) => {
    const auth = fakeAuth(null);
    await setup('/entrar', auth);
    await fill(e, p);
    await userEvent.click(submitBtn());
    for (const [input, key] of [
      [emailInput(), ek],
      [passwordInput(), pk],
    ] as const) {
      if (key) {
        expect(input).toHaveAttribute('aria-invalid', 'true');
        expect(input).toHaveAccessibleDescription(t(key));
      } else {
        expect(input).not.toHaveAttribute('aria-invalid');
      }
    }
    expect(first === 'email' ? emailInput() : passwordInput()).toHaveFocus();
    expect(auth.signIn).not.toHaveBeenCalled();
    expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
  });

  it('one request on double submit; pending state; axe clean while pending', async () => {
    let resolve: (r: AuthResult) => void = () => undefined;
    const auth = fakeAuth(null);
    auth.signIn.mockImplementation(() => new Promise((r) => (resolve = r)));
    await setup('/entrar', auth);
    await fill(' a@example.com ', 'pw');
    await userEvent.click(submitBtn());
    await userEvent.click(submitBtn());
    await userEvent.keyboard('{Enter}');
    expect(auth.signIn).toHaveBeenCalledTimes(1);
    expect(auth.signIn).toHaveBeenCalledWith('a@example.com', 'pw', undefined);
    expect(submitBtn()).toHaveAttribute('aria-disabled', 'true');
    expect(submitBtn()).toHaveTextContent(t('auth.signIn.pending'));
    expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
    await act(async () => {
      resolve({ ok: false, error: { status: 401, code: 'INVALID_EMAIL_OR_PASSWORD' } });
      await Promise.resolve();
    });
    expect(submitBtn()).not.toHaveAttribute('aria-disabled');
    expect(submitBtn()).toHaveTextContent(t('auth.signIn.submit'));
  });

  it('offline sends nothing and shows the offline copy', async () => {
    const auth = fakeAuth(null);
    await setup('/entrar', auth);
    await fill('a@example.com', 'pw');
    act(() => {
      onlineManager.setOnline(false);
    });
    await userEvent.click(submitBtn());
    expect(auth.signIn).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(t('auth.errors.offline'));
  });

  it('success clears the cache, then continues to next (replace); keeps unknown params on Entrar', async () => {
    let me: typeof FAKE_ME | null = null;
    const auth = fakeAuth(() => Promise.resolve(me));
    auth.signIn.mockImplementation(() => {
      me = FAKE_ME;
      return Promise.resolve({ ok: true });
    });
    const { router, queryClient } = await setup('/entrar?next=%2Fsemana%3Fx%3D1&foo=bar', auth);
    expect(router.state.location.search).toMatchObject({ foo: 'bar', next: '/semana?x=1' });
    expect(router.state.location.searchStr).toContain('foo=bar');
    queryClient.setQueryData(['seeded', 'other-person'], { secret: 'Pessoa B' });
    await fill('a@example.com', 'pw');
    const getMeCalls = auth.getMe.mock.calls.length;
    await userEvent.click(submitBtn());
    await waitFor(() => {
      expect(router.state.location.href).toBe('/semana?x=1');
    });
    expect(router.history.length).toBe(1);
    expect(queryClient.getQueryData(['seeded', 'other-person'])).toBeUndefined();
    // The guard asks the server again; the sign-in response body is never trusted.
    expect(auth.getMe.mock.calls.length).toBeGreaterThan(getMeCalls);
    expect(
      await screen.findByRole('heading', { level: 1, name: t('nav.week') }),
    ).toBeInTheDocument();
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });
});

describe('Entrar: sign-in ok but the session check bounces back', () => {
  it.each([
    ['the guard redirects back (getMe null)', false],
    ['the navigation rejects', true],
  ] as const)(
    '%s: unlocks the form with the generic error; password stays cleared',
    async (_name, reject) => {
      const auth = fakeAuth(null);
      const rejection = vi.fn();
      window.addEventListener('unhandledrejection', rejection);
      const { router } = await setup('/entrar?next=%2Fsemana', auth);
      if (reject) {
        vi.spyOn(router, 'navigate').mockRejectedValueOnce(new Error('boom'));
      }
      await fill('a@example.com', 'pw-segredo');
      await userEvent.click(submitBtn());
      await waitFor(() => {
        expect(screen.getByRole('alert')).toHaveTextContent(t('auth.errors.generic'));
      });
      expect(auth.signIn).toHaveBeenCalledTimes(1);
      expect(router.state.location.pathname).toBe('/entrar');
      expect(submitBtn()).not.toHaveAttribute('aria-disabled');
      expect(submitBtn()).toHaveTextContent(t('auth.signIn.submit'));
      expect(passwordInput()).toHaveValue('');
      // The form works again: a second attempt sends a second request.
      await userEvent.type(passwordInput(), 'pw');
      await userEvent.click(submitBtn());
      await waitFor(() => {
        expect(auth.signIn).toHaveBeenCalledTimes(2);
      });
      window.removeEventListener('unhandledrejection', rejection);
      expect(rejection).not.toHaveBeenCalled();
    },
  );
});

describe('Entrar errors (AC7)', () => {
  it.each([
    [{ status: 401, code: 'INVALID_EMAIL_OR_PASSWORD' }, 'auth.errors.invalidCredentials'],
    [{ status: 400, code: 'PASSWORD_TOO_SHORT' }, 'auth.errors.invalidCredentials'],
    [{ status: 429 }, 'auth.errors.rateLimited'],
    [{ status: 403, code: 'forbidden_origin' }, 'auth.errors.forbidden'],
    [{ status: 503, code: 'auth_unconfigured' }, 'auth.errors.unavailable'],
    ['network', 'auth.errors.offline'],
    [{ status: 500, code: 'segredo-xyz' }, 'auth.errors.generic'],
  ] as const)('%j → %s in the alert region; server text never shown', async (error, key) => {
    const auth = fakeAuth(null, {
      ok: false,
      error: typeof error === 'string' ? error : { ...error, message: 'segredo-xyz' },
    } as AuthResult);
    const log = vi.spyOn(console, 'error');
    const warn = vi.spyOn(console, 'warn');
    const info = vi.spyOn(console, 'log');
    await setup('/entrar', auth);
    await fill('a@example.com', 'pw-segredo');
    await userEvent.click(submitBtn());
    const alert = screen.getByRole('alert');
    await waitFor(() => {
      expect(alert).toHaveTextContent(t(key));
    });
    // The alert region sits above the submit button and is the same node throughout.
    expect(
      alert.compareDocumentPosition(submitBtn()) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(document.body.textContent).not.toContain('segredo-xyz');
    for (const spy of [log, warn, info]) {
      expect(JSON.stringify(spy.mock.calls)).not.toMatch(/segredo|a@example\.com|pw-segredo/);
    }
    expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
  });

  it('INVALID_EMAIL is an email field error, focused', async () => {
    const auth = fakeAuth(null, { ok: false, error: { status: 400, code: 'INVALID_EMAIL' } });
    await setup('/entrar', auth);
    await fill('a@example.com', 'pw');
    await userEvent.click(submitBtn());
    await waitFor(() => {
      expect(emailInput()).toHaveAttribute('aria-invalid', 'true');
    });
    expect(emailInput()).toHaveAccessibleDescription(t('auth.fields.errors.emailInvalid'));
    expect(emailInput()).toHaveFocus();
    expect(screen.getByRole('alert')).toBeEmptyDOMElement();
  });
});

describe('Entrar: OAuth continuation (013a)', () => {
  const SIGNED = 'response_type=code&client_id=x&scope=prato&ba_param=client_id&sig=abc';
  const CONSENT = `/autorizar?${SIGNED}`;

  it('with a signed query, follows the server continuation and skips next', async () => {
    const auth = fakeAuth(null, { ok: true, redirect: CONSENT });
    const { router } = await setup(`/entrar?${SIGNED}&next=%2Fcompras`, auth);
    await fill('a@example.com', 'pw');
    await userEvent.click(submitBtn());
    await waitFor(() => {
      expect(leavePage).toHaveBeenCalledWith(CONSENT);
    });
    expect(router.state.location.pathname).toBe('/entrar');
    expect(submitBtn()).toHaveAttribute('aria-disabled', 'true');
    // The signed part only (`next` and unnamed params are dropped) travels as `oauth_query`.
    expect(auth.signIn).toHaveBeenCalledWith(
      'a@example.com',
      'pw',
      'client_id=x&ba_param=client_id&sig=abc',
    );
  });

  it('without a signed query, sign-in sends no oauth_query', async () => {
    const auth = fakeAuth(null);
    await setup('/entrar?sig=x&next=%2Fcompras', auth);
    await fill('a@example.com', 'pw');
    await userEvent.click(submitBtn());
    await waitFor(() => {
      expect(auth.signIn).toHaveBeenCalledWith('a@example.com', 'pw', undefined);
    });
  });

  it.each([
    'https://evil.example/autorizar?x=1',
    '//evil.example/autorizar',
    '/.//evil.example',
    '/a/..//evil.example',
    '/%2e//evil.example',
    `${window.location.origin}//evil.example`,
  ])('refuses a cross-origin continuation %s', async (redirect) => {
    const auth = fakeAuth(null, { ok: true, redirect });
    await setup(`/entrar?${SIGNED}`, auth);
    await fill('a@example.com', 'pw');
    await userEvent.click(submitBtn());
    expect(await screen.findByRole('alert')).toHaveTextContent(t('auth.errors.generic'));
    expect(leavePage).not.toHaveBeenCalled();
  });

  it('follows an absolute same-origin continuation as a path', async () => {
    const auth = fakeAuth(null, { ok: true, redirect: `${window.location.origin}${CONSENT}` });
    await setup(`/entrar?${SIGNED}`, auth);
    await fill('a@example.com', 'pw');
    await userEvent.click(submitBtn());
    await waitFor(() => {
      expect(leavePage).toHaveBeenCalledWith(CONSENT);
    });
  });

  it('a success without a continuation URL unlocks with the generic error', async () => {
    const auth = fakeAuth(null, { ok: true });
    await setup(`/entrar?${SIGNED}`, auth);
    await fill('a@example.com', 'pw');
    await userEvent.click(submitBtn());
    expect(await screen.findByRole('alert')).toHaveTextContent(t('auth.errors.generic'));
    expect(leavePage).not.toHaveBeenCalled();
    expect(submitBtn()).not.toHaveAttribute('aria-disabled');
  });

  it('a tampered or expired query gives the OAuth copy', async () => {
    const auth = fakeAuth(null, {
      ok: false,
      error: { status: 400, code: 'OAUTH_REQUEST_INVALID' },
    });
    await setup(`/entrar?${SIGNED}`, auth);
    await fill('a@example.com', 'pw');
    await userEvent.click(submitBtn());
    expect(await screen.findByRole('alert')).toHaveTextContent(
      t('auth.errors.oauthRequestInvalid'),
    );
  });

  it('already signed in with a signed query: the form stays (no app redirect)', async () => {
    const { router } = await setup(`/entrar?${SIGNED}`, fakeAuth(FAKE_ME));
    expect(router.state.location.pathname).toBe('/entrar');
    expect(emailInput()).toBeInTheDocument();
  });

  it('keeps a real signed query (repeated ba_param, +, digits, base64 sig) unchanged', async () => {
    const real =
      'response_type=code&scope=prato+offline_access&state=1e3&exp=1796214169' +
      '&ba_param=exp&ba_param=scope&ba_param=state&sig=a%2Bb%2Fc%3D';
    const { router } = await setup(`/entrar?${real}`);
    expect(router.state.location.searchStr).toBe(`?${real}`);
    expect(screen.getByRole('link', { name: t('auth.signUp.title') })).toHaveAttribute(
      'href',
      `/criar-conta?${real}`,
    );
  });

  it('the Criar conta link keeps the signed query', async () => {
    await setup(`/entrar?${SIGNED}`);
    expect(screen.getByRole('link', { name: t('auth.signUp.title') })).toHaveAttribute(
      'href',
      `/criar-conta?${SIGNED}`,
    );
  });
});
