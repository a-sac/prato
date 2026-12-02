import { QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { t } from '@/i18n';
import { createQueryClient } from '@/lib/query-client';
import { createAppRouter } from '@/router';
import { FAKE_HOUSEHOLD, FAKE_ME, fakeAuth } from '@/test/fake-auth';
import type { AuthApi, Me, AuthResult } from './api.ts';

afterEach(() => {
  cleanup();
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

const PW = 'segredo-123456';
const nameInput = () => screen.getByLabelText(t('auth.fields.name'));
const emailInput = () => screen.getByLabelText(t('auth.fields.email'));
const passwordInput = () => screen.getByLabelText(t('auth.fields.password'));
const toggle = () => screen.getByRole('button', { name: t('auth.password.show') });
const submitBtn = () =>
  screen.getByRole('button', {
    name: new RegExp(`^(${t('auth.signUp.submit')}|${t('auth.signUp.pending')})$`),
  });
const entrarLink = () => screen.getByRole('link', { name: t('auth.signIn.title') });
const hint = t('auth.fields.passwordHint', { min: 12 });
const containing = (s: string) => new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));

async function fill(name: string, email: string, password: string) {
  if (name) await userEvent.type(nameInput(), name);
  if (email) await userEvent.type(emailInput(), email);
  if (password) await userEvent.type(passwordInput(), password);
}

describe('Criar conta form (011d AC1)', () => {
  it('layout, title, attributes, hint; axe clean', async () => {
    await setup('/criar-conta');
    expect(document.title).toBe(`${t('auth.signUp.title')} · Prato`);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(t('auth.signUp.title'));
    expect(screen.queryByRole('navigation')).toBeNull();
    expect(document.querySelectorAll('main#conteudo')).toHaveLength(1);
    const form = document.querySelector('form');
    expect(form).toHaveAttribute('method', 'post');
    expect(form).toHaveAttribute('novalidate');
    expect(nameInput()).toHaveAttribute('name', 'name');
    expect(nameInput()).toHaveAttribute('autocomplete', 'name');
    for (const [k, v] of Object.entries({
      type: 'email',
      name: 'email',
      autocomplete: 'username',
      autocapitalize: 'none',
      autocorrect: 'off',
      spellcheck: 'false',
    })) {
      expect(emailInput()).toHaveAttribute(k, v);
    }
    const pw = passwordInput();
    for (const [k, v] of Object.entries({
      type: 'password',
      name: 'password',
      autocomplete: 'new-password',
      passwordrules: 'minlength: 12; maxlength: 128;',
    })) {
      expect(pw).toHaveAttribute(k, v);
    }
    expect(pw).not.toHaveAttribute('maxlength');
    expect(pw).toHaveAccessibleDescription(hint);
    expect(screen.getByText(hint)).toBeVisible();
    expect(screen.getByRole('alert')).toBeEmptyDOMElement();
    expect(screen.getByText(t('auth.signUp.haveAccount'))).toBeInTheDocument();
    expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
  });

  it('show/hide toggle keeps value and focus', async () => {
    await setup('/criar-conta');
    await userEvent.type(passwordInput(), PW);
    toggle().focus();
    await userEvent.keyboard('{Enter}');
    expect(passwordInput()).toHaveAttribute('type', 'text');
    expect(toggle()).toHaveAttribute('aria-pressed', 'true');
    expect(toggle()).toHaveFocus();
    expect(passwordInput()).toHaveValue(PW);
  });

  it('tab order: skip link → Nome → Email → Palavra-passe → toggle → Criar conta → Entrar; Enter submits', async () => {
    const auth = fakeAuth(null);
    auth.signUp.mockImplementation(() => new Promise(() => undefined));
    await setup('/criar-conta', auth);
    const order = [
      screen.getByRole('link', { name: t('shell.skipToContent') }),
      nameInput(),
      emailInput(),
      passwordInput(),
      toggle(),
      submitBtn(),
      entrarLink(),
    ];
    for (const el of order) {
      await userEvent.tab();
      expect(el).toHaveFocus();
    }
    await fill('Pessoa C', 'c@example.com', PW);
    await userEvent.keyboard('{Enter}');
    await waitFor(() => {
      expect(auth.signUp).toHaveBeenCalledTimes(1);
    });
  });
});

describe('Criar conta submit (011d AC3)', () => {
  it.each([
    ['', '', '', ['nameRequired', 'emailRequired', 'passwordTooShort'], 'name'],
    ['   ', 'c@example.com', PW, ['nameRequired', null, null], 'name'],
    ['x'.repeat(61), 'c@example.com', PW, ['nameTooLong', null, null], 'name'],
    ['Pessoa C', 'c@b', PW, [null, 'emailInvalid', null], 'email'],
    ['Pessoa C', 'c@example.com', 'curta', [null, null, 'passwordTooShort'], 'password'],
    ['Pessoa C', 'c@example.com', 'p'.repeat(129), [null, null, 'passwordTooLong'], 'password'],
  ] as const)('client checks %j/%j: errors, focus, no request', async (n, e, p, keys, first) => {
    const auth = fakeAuth(null);
    await setup('/criar-conta', auth);
    if (p.length > 50) {
      await fill(n, e, '');
      passwordInput().focus();
      await userEvent.paste(p);
    } else {
      await fill(n, e, p);
    }
    await userEvent.click(submitBtn());
    const inputs = [nameInput(), emailInput(), passwordInput()];
    keys.forEach((k, i) => {
      const input = inputs[i];
      if (k) {
        expect(input).toHaveAttribute('aria-invalid', 'true');
        expect(input?.getAttribute('aria-describedby')).toBeTruthy();
        expect(input).toHaveAccessibleDescription(
          containing(
            t(`auth.fields.errors.${k}`, { min: 12, max: k === 'nameTooLong' ? 60 : 128 }),
          ),
        );
      } else {
        expect(input).not.toHaveAttribute('aria-invalid');
      }
    });
    expect(
      { name: nameInput(), email: emailInput(), password: passwordInput() }[first],
    ).toHaveFocus();
    expect(auth.signUp).not.toHaveBeenCalled();
    expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
  });

  it('one request on double submit with the trimmed name; pending; axe clean while pending', async () => {
    let resolve: (r: AuthResult) => void = () => undefined;
    const auth = fakeAuth(null);
    auth.signUp.mockImplementation(() => new Promise((r) => (resolve = r)));
    await setup('/criar-conta', auth);
    await fill('  Pessoa C ', ' c@example.com ', PW);
    await userEvent.click(submitBtn());
    await userEvent.click(submitBtn());
    await userEvent.keyboard('{Enter}');
    expect(auth.signUp).toHaveBeenCalledTimes(1);
    expect(auth.signUp).toHaveBeenCalledWith('Pessoa C', 'c@example.com', PW, undefined);
    expect(submitBtn()).toHaveAttribute('aria-disabled', 'true');
    expect(submitBtn()).toHaveTextContent(t('auth.signUp.pending'));
    expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
    await act(async () => {
      resolve({ ok: false, error: { status: 400, code: 'SIGN_UP_UNAVAILABLE' } });
      await Promise.resolve();
    });
    expect(submitBtn()).not.toHaveAttribute('aria-disabled');
    expect(submitBtn()).toHaveTextContent(t('auth.signUp.submit'));
  });

  it('offline sends nothing and shows the offline copy', async () => {
    const auth = fakeAuth(null);
    await setup('/criar-conta', auth);
    await fill('Pessoa C', 'c@example.com', PW);
    act(() => {
      onlineManager.setOnline(false);
    });
    await userEvent.click(submitBtn());
    expect(auth.signUp).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(t('auth.errors.offline'));
  });

  it('success clears the cache, then continues to next (replace); the guard asks the server', async () => {
    let me: Me | null = null;
    const C: Me = {
      userId: 'u-c',
      name: 'Pessoa C',
      email: 'c@example.com',
      household: FAKE_HOUSEHOLD,
    };
    const auth = fakeAuth(() => Promise.resolve(me));
    auth.signUp.mockImplementation(() => {
      me = C;
      return Promise.resolve({ ok: true });
    });
    const { router, queryClient } = await setup('/criar-conta?next=%2Fsemana&foo=bar', auth);
    expect(router.state.location.search).toMatchObject({ foo: 'bar', next: '/semana' });
    queryClient.setQueryData(['seeded', 'other-person'], { secret: 'Pessoa B' });
    const clearCache = vi.spyOn(router, 'clearCache');
    await fill('Pessoa C', 'c@example.com', PW);
    const getMeCalls = auth.getMe.mock.calls.length;
    await userEvent.click(submitBtn());
    await waitFor(() => {
      expect(router.state.location.href).toBe('/semana');
    });
    expect(router.history.length).toBe(1);
    expect(clearCache).toHaveBeenCalled();
    expect(queryClient.getQueryData(['seeded', 'other-person'])).toBeUndefined();
    expect(auth.getMe.mock.calls.length).toBeGreaterThan(getMeCalls);
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });

  it('a name with an invisible character is a name error and sends nothing', async () => {
    const auth = fakeAuth(null);
    await setup('/criar-conta', auth);
    await fill('Pessoa\u200DC', 'c@example.com', PW);
    await userEvent.click(submitBtn());
    expect(await screen.findByText(t('auth.fields.errors.nameInvalid'))).toBeInTheDocument();
    expect(nameInput()).toHaveFocus();
    expect(auth.signUp).not.toHaveBeenCalled();
  });

  it('success without next → /hoje', async () => {
    let me: Me | null = null;
    const auth = fakeAuth(() => Promise.resolve(me));
    auth.signUp.mockImplementation(() => {
      me = FAKE_ME;
      return Promise.resolve({ ok: true });
    });
    const { router } = await setup('/criar-conta?next=https%3A%2F%2Fevil.example', auth);
    await fill('Pessoa A', 'a@example.com', PW);
    await userEvent.click(submitBtn());
    await waitFor(() => {
      expect(router.state.location.href).toBe('/hoje');
    });
  });
});

describe('Criar conta errors (011d AC4)', () => {
  it.each([
    [{ status: 400, code: 'SIGN_UP_UNAVAILABLE' }, 'auth.errors.signUpUnavailable'],
    [{ status: 429, code: 'TOO_MANY_REQUESTS' }, 'auth.errors.signUpRateLimited'],
    [{ status: 403, code: 'FORBIDDEN' }, 'auth.errors.forbidden'],
    [{ status: 503 }, 'auth.errors.unavailable'],
    ['network', 'auth.errors.offline'],
    [{ status: 500, code: 'segredo-xyz' }, 'auth.errors.generic'],
  ] as const)(
    '%j → %s in the alert above the button; server text never shown',
    async (error, key) => {
      const auth = fakeAuth(null);
      auth.signUp.mockResolvedValue({
        ok: false,
        error: typeof error === 'string' ? error : { ...error, message: 'segredo-xyz' },
      } as AuthResult);
      const logs = [
        vi.spyOn(console, 'error'),
        vi.spyOn(console, 'warn'),
        vi.spyOn(console, 'log'),
      ];
      await setup('/criar-conta', auth);
      await fill('Pessoa C', 'c@example.com', PW);
      await userEvent.click(submitBtn());
      const alert = screen.getByRole('alert');
      await waitFor(() => {
        expect(alert).toHaveTextContent(t(key));
      });
      expect(
        alert.compareDocumentPosition(submitBtn()) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(document.body.textContent).not.toContain('segredo-xyz');
      for (const spy of logs) {
        expect(JSON.stringify(spy.mock.calls)).not.toMatch(/segredo|c@example\.com|Pessoa C/);
      }
      expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
    },
  );

  it.each([
    ['INVALID_NAME', 'name', 'auth.fields.errors.nameInvalid'],
    ['INVALID_EMAIL', 'email', 'auth.fields.errors.emailInvalid'],
    ['PASSWORD_TOO_SHORT', 'password', 'auth.fields.errors.passwordTooShort'],
    ['PASSWORD_TOO_LONG', 'password', 'auth.fields.errors.passwordTooLong'],
  ] as const)('%s is a %s field error, focused', async (code, field, key) => {
    const auth = fakeAuth(null);
    auth.signUp.mockResolvedValue({ ok: false, error: { status: 400, code } });
    await setup('/criar-conta', auth);
    await fill('Pessoa C', 'c@example.com', PW);
    await userEvent.click(submitBtn());
    const input = { name: nameInput, email: emailInput, password: passwordInput }[field]();
    await waitFor(() => {
      expect(input).toHaveAttribute('aria-invalid', 'true');
    });
    expect(input).toHaveAccessibleDescription(containing(t(key, { min: 12, max: 128 })));
    expect(input).toHaveFocus();
    expect(screen.getByRole('alert')).toBeEmptyDOMElement();
  });
});

describe('Links and signed-in redirect (011d AC5)', () => {
  it('Criar conta → Entrar keeps the search string unchanged', async () => {
    const { router } = await setup('/criar-conta?next=%2Fcompras&x=1');
    expect(entrarLink()).toHaveAttribute('href', '/entrar?next=%2Fcompras&x=1');
    await userEvent.click(entrarLink());
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/entrar');
    });
    expect(router.state.location.searchStr).toBe('?next=%2Fcompras&x=1');
  });

  it('Entrar → Criar conta keeps the search string unchanged', async () => {
    const { router } = await setup('/entrar?next=%2Fcompras&x=1');
    expect(screen.getByText(t('auth.signIn.noAccount'))).toBeInTheDocument();
    expect(screen.getByText(t('auth.signIn.forgot'))).toBeInTheDocument();
    const link = screen.getByRole('link', { name: t('auth.signUp.title') });
    expect(link).toHaveAttribute('href', '/criar-conta?next=%2Fcompras&x=1');
    await userEvent.click(link);
    await screen.findByRole('heading', { level: 1, name: t('auth.signUp.title') });
    expect(router.state.location.searchStr).toBe('?next=%2Fcompras&x=1');
    expect(router.state.location.search).toMatchObject({ next: '/compras', x: '1' });
  });

  it.each([
    ['/criar-conta', '/entrar', t('auth.signIn.title')],
    ['/entrar', '/criar-conta', t('auth.signUp.title')],
  ])('%s → %s keeps an OAuth-like query byte for byte', async (from, to, name) => {
    const q = '?client_id=abc&scope=openid+profile&state=x%2By%3D&sig=AbC-_%3D%3D&exp=1';
    const { router } = await setup(`${from}${q}`);
    const link = screen.getByRole('link', { name });
    expect(link).toHaveAttribute('href', `${to}${q}`);
    await userEvent.click(link);
    await waitFor(() => {
      expect(router.state.location.pathname).toBe(to);
    });
    expect(router.state.location.searchStr).toBe(q);
  });

  it.each([
    ['/criar-conta?next=%2Fcompras', '/compras'],
    ['/criar-conta', '/hoje'],
    ['/criar-conta?next=%2Fcriar-conta', '/hoje'],
  ])('signed in: %s → %s (replace)', async (from, to) => {
    const { router } = await setup(from, fakeAuth(FAKE_ME));
    expect(router.state.location.href).toBe(to);
    expect(router.history.length).toBe(1);
  });

  it('when /api/me fails, the form still renders', async () => {
    const { router } = await setup(
      '/criar-conta',
      fakeAuth(() => Promise.reject(new Error('x'))),
    );
    expect(router.state.location.pathname).toBe('/criar-conta');
    expect(nameInput()).toBeInTheDocument();
  });
});

describe('Criar conta: OAuth continuation (013a)', () => {
  it('sends only the signed part of the page query as oauth_query', async () => {
    const auth = fakeAuth(null);
    await setup('/criar-conta?next=%2Fx&client_id=c&ba_param=client_id&sig=s', auth);
    await fill('Pessoa C', 'c@example.com', PW);
    await userEvent.click(submitBtn());
    await waitFor(() => {
      expect(auth.signUp).toHaveBeenCalledWith(
        'Pessoa C',
        'c@example.com',
        PW,
        'client_id=c&ba_param=client_id&sig=s',
      );
    });
  });
});
