import { QueryClient } from '@tanstack/react-query';
import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import {
  ConsentInfoError,
  MeError,
  NetworkError,
  createAuthApi,
  parseConsentInfo,
  parseMe,
  safeRedirect,
} from './api.ts';
import type { AuthClientLike } from './api.ts';
import { meKey, meQuery } from './session.ts';

const HOUSEHOLD = { id: 'h1', name: null, role: 'owner' } as const;
const ME = { userId: 'u1', name: 'Pessoa A', email: 'a@example.com', household: HOUSEHOLD };
const body = {
  user: { id: 'u1', name: 'Pessoa A', email: 'a@example.com', image: null },
  person: { id: 'p1' },
  household: { ...HOUSEHOLD, userId: 'u1', email: 'b@example.com' },
  token: 'tok-secret',
  session: { token: 'tok-secret' },
};

const json = (status: number, b: unknown) =>
  new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });

const unused = () => Promise.reject(new Error('unused'));
const noClient: AuthClientLike = {
  signIn: { email: unused },
  signUp: { email: unused },
  signOut: unused,
  oauth2: { consent: unused },
};

describe('parseMe', () => {
  it('keeps only userId, name, email and household {id, name, role}', () => {
    expect(parseMe(200, body)).toEqual(ME);
  });
  it('household: null and named households pass (012c AC1)', () => {
    expect(parseMe(200, { ...body, household: null })).toEqual({ ...ME, household: null });
    const named = { id: 'h1', name: 'Casa', role: 'partner' };
    expect(parseMe(200, { ...body, household: named })).toEqual({ ...ME, household: named });
  });
  it.each([
    ['missing', undefined],
    ['a string', 'h1'],
    ['an array', []],
    ['an unknown role', { id: 'h1', name: null, role: 'admin' }],
    ['no role', { id: 'h1', name: null }],
    ['an empty id', { id: '', name: null, role: 'owner' }],
    ['a numeric name', { id: 'h1', name: 1, role: 'owner' }],
    ['a missing name', { id: 'h1', role: 'owner' }],
  ])('a household that is %s throws MeError (012c AC1, fail closed)', (_n, household) => {
    expect(() => parseMe(200, { ...body, household })).toThrow(MeError);
  });
  it('T2: never throws anything but MeError on any JSON; exact key sets; no injected keys', () => {
    const inject = { email: 'x@example.com', userId: 'u-x', token: 'tok-x' };
    const record = fc.record({
      id: fc.string(),
      name: fc.option(fc.string(), { nil: null }),
      role: fc.constantFrom('owner', 'partner', 'admin'),
    });
    const household = fc.oneof(fc.constant(null), record, fc.jsonValue());
    const user = fc.record({ id: fc.string(), name: fc.string(), email: fc.string() });
    const anyBody = fc.oneof(
      fc.jsonValue(),
      fc.record({ user, household }),
      fc.record({ user, household: record.map((h) => ({ ...inject, ...h })) }),
    );
    fc.assert(
      fc.property(fc.constantFrom(200, 401, 500), anyBody, (status, b) => {
        let me;
        try {
          me = parseMe(status, b);
        } catch (e) {
          expect(e).toBeInstanceOf(MeError);
          return;
        }
        if (me === null) return;
        expect(Object.keys(me).sort()).toEqual(['email', 'household', 'name', 'userId']);
        if (me.household !== null) {
          expect(Object.keys(me.household).sort()).toEqual(['id', 'name', 'role']);
          expect(JSON.stringify(me.household)).not.toContain('tok-x');
        }
      }),
      { numRuns: 300, seed: 12_032 },
    );
  });
  it('401 is null', () => {
    expect(parseMe(401, { code: 'unauthenticated' })).toBeNull();
  });
  it.each([
    [500, body],
    [503, { code: 'auth_unconfigured' }],
    [403, { code: 'forbidden_origin' }],
    [200, null],
    [200, 'x'],
    [200, { user: { id: '', name: 'A', email: 'a@example.com' } }],
    [200, { user: { id: 'u1', name: 1, email: 'a@example.com' } }],
    [200, { user: { id: 'u1', name: 'A' } }],
  ])('%i %j throws', (status, b) => {
    expect(() => parseMe(status, b)).toThrow();
  });
});

describe('createAuthApi', () => {
  it('getMe fetches same-origin /api/me and caches only the three fields', async () => {
    const fetchImpl = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(() =>
      Promise.resolve(json(200, body)),
    );
    const auth = createAuthApi(noClient, fetchImpl);
    const qc = new QueryClient();
    const me = await qc.query(meQuery(auth));
    expect(me).toEqual(ME);
    expect(qc.getQueryData(meKey)).toEqual(ME);
    expect(
      JSON.stringify(
        qc
          .getQueryCache()
          .getAll()
          .map((q) => q.state),
      ),
    ).not.toContain('tok');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] ?? [];
    expect(url).toBe('/api/me');
    expect(init?.credentials).toBe('same-origin');
    expect(String(url)).not.toContain('get-session');
  });

  it('getMe: 401 → null, network failure → NetworkError, malformed → error', async () => {
    const unauth = json(401, { error: 'unauthenticated' });
    expect(await createAuthApi(noClient, () => Promise.resolve(unauth)).getMe()).toBeNull();
    expect(unauth.bodyUsed).toBe(true);
    await expect(
      createAuthApi(noClient, () => Promise.reject(new TypeError('Failed to fetch'))).getMe(),
    ).rejects.toBeInstanceOf(NetworkError);
    await expect(
      createAuthApi(noClient, () =>
        Promise.resolve(new Response('<html>', { status: 200 })),
      ).getMe(),
    ).rejects.toThrow();
  });

  it('signIn maps the client result to ok / { status, code } / network, never the message', async () => {
    const email = vi.fn<AuthClientLike['signIn']['email']>();
    const auth = createAuthApi({ ...noClient, signIn: { email } }, unused);
    email.mockResolvedValueOnce({ data: { token: 'x' }, error: null });
    expect(await auth.signIn('a@example.com', 'pw')).toEqual({ ok: true });
    expect(email).toHaveBeenLastCalledWith({ email: 'a@example.com', password: 'pw' });
    email.mockResolvedValueOnce({ data: {}, error: null });
    await auth.signIn('a@example.com', 'pw', 'sig=s&ba_param=sig');
    expect(email).toHaveBeenLastCalledWith({
      email: 'a@example.com',
      password: 'pw',
      oauth_query: 'sig=s&ba_param=sig',
    });
    email.mockResolvedValueOnce({
      data: null,
      error: { status: 401, code: 'INVALID_EMAIL_OR_PASSWORD', message: 'segredo-xyz' },
    });
    const res = await auth.signIn('a@example.com', 'pw');
    expect(res).toEqual({ ok: false, error: { status: 401, code: 'INVALID_EMAIL_OR_PASSWORD' } });
    email.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    expect(await auth.signIn('a@example.com', 'pw')).toEqual({ ok: false, error: 'network' });
  });

  it('signUp (011d) sends name, email, password; maps the result like signIn', async () => {
    const email = vi.fn<AuthClientLike['signUp']['email']>();
    const auth = createAuthApi({ ...noClient, signUp: { email } }, unused);
    email.mockResolvedValueOnce({ data: { token: 'x', user: { id: 'u' } }, error: null });
    expect(await auth.signUp('Pessoa C', 'c@example.com', 'pw')).toEqual({ ok: true });
    expect(email).toHaveBeenLastCalledWith({
      name: 'Pessoa C',
      email: 'c@example.com',
      password: 'pw',
    });
    email.mockResolvedValueOnce({ data: {}, error: null });
    await auth.signUp('Pessoa C', 'c@example.com', 'pw', 'sig=s&ba_param=sig');
    expect(email).toHaveBeenLastCalledWith({
      name: 'Pessoa C',
      email: 'c@example.com',
      password: 'pw',
      oauth_query: 'sig=s&ba_param=sig',
    });
    email.mockResolvedValueOnce({
      data: null,
      error: { status: 400, code: 'SIGN_UP_UNAVAILABLE', message: 'segredo-xyz' },
    });
    expect(await auth.signUp('N', 'c@example.com', 'pw')).toEqual({
      ok: false,
      error: { status: 400, code: 'SIGN_UP_UNAVAILABLE' },
    });
    email.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    expect(await auth.signUp('N', 'c@example.com', 'pw')).toEqual({ ok: false, error: 'network' });
  });

  it('signOut (011d) maps ok / { status, code } / network', async () => {
    const signOut = vi.fn<AuthClientLike['signOut']>();
    const auth = createAuthApi({ ...noClient, signOut }, unused);
    signOut.mockResolvedValueOnce({ data: { success: true }, error: null });
    expect(await auth.signOut()).toEqual({ ok: true });
    signOut.mockResolvedValueOnce({ data: null, error: { status: 403, message: 'segredo' } });
    expect(await auth.signOut()).toEqual({ ok: false, error: { status: 403, code: undefined } });
    signOut.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    expect(await auth.signOut()).toEqual({ ok: false, error: 'network' });
  });
});

describe('meQuery', () => {
  it('options: key, 5 min stale, refetch on focus always, network mode always, retry only network errors', () => {
    const q = meQuery({
      getMe: () => Promise.resolve(null),
      signIn: () => Promise.resolve({ ok: true }),
      signUp: () => Promise.resolve({ ok: true }),
      signOut: () => Promise.resolve({ ok: true }),
      consentInfo: unused,
      consent: unused,
    });
    expect(q.queryKey).toEqual(meKey);
    expect(q.staleTime).toBe(5 * 60_000);
    // 'always', not `true`: a focus refetches even inside the 5 min staleTime.
    expect(q.refetchOnWindowFocus).toBe('always');
    // 'always': an offline cold start fails into the error state instead of pausing.
    expect(q.networkMode).toBe('always');
    const retry = q.retry as (n: number, e: unknown) => boolean;
    expect(retry(0, new NetworkError())).toBe(true);
    expect(retry(3, new NetworkError())).toBe(false);
    expect(retry(0, new Error('500'))).toBe(false);
  });

  it('queryFn drops unknown fields even from a fake AuthApi', async () => {
    const qc = new QueryClient();
    const leaky = { ...ME, token: 'tok', person: { id: 'p1' } };
    await qc.query(
      meQuery({
        getMe: () => Promise.resolve(leaky),
        signIn: () => Promise.resolve({ ok: true }),
        signUp: () => Promise.resolve({ ok: true }),
        signOut: () => Promise.resolve({ ok: true }),
        consentInfo: unused,
        consent: unused,
      }),
    );
    expect(qc.getQueryData(meKey)).toEqual(ME);
  });
});

describe('013a: continuation URLs and consent', () => {
  const INFO = {
    client: 'claude' as const,
    redirectHost: 'claude.ai',
    loopback: false,
  };

  it('safeRedirect keeps same-origin paths and http(s) URLs only', () => {
    expect(safeRedirect('/autorizar?a=1')).toBe('/autorizar?a=1');
    expect(safeRedirect('https://claude.ai/api/mcp/auth_callback?code=c')).toBe(
      'https://claude.ai/api/mcp/auth_callback?code=c',
    );
    expect(safeRedirect('http://127.0.0.1:51234/callback?code=c')).toBe(
      'http://127.0.0.1:51234/callback?code=c',
    );
    for (const bad of [
      'javascript:alert(1)',
      'data:text/html,x',
      '//evil.example/x',
      '/\t/evil.example',
      '/ /evil.example',
      'https://claude.ai/cb?x=a b',
      'https://claude.ai\\@evil.example/',
      '/autorizar\u0000',
      '/autorizar\u007f',
      '\n/autorizar',
      '/\\evil.example',
      '/.//evil.example',
      '/a/..//evil.example',
      '/%2e//evil.example',
      '',
      'nada',
      42,
      null,
      `/${'x'.repeat(5000)}`,
    ]) {
      expect(safeRedirect(bad)).toBeNull();
    }
  });

  it('signIn returns the server continuation only when redirect is true and the URL is safe', async () => {
    const email = vi.fn();
    const auth = createAuthApi({ ...noClient, signIn: { email } }, unused);
    email.mockResolvedValueOnce({ data: { redirect: true, url: '/autorizar?sig=x' }, error: null });
    expect(await auth.signIn('a@example.com', 'pw')).toEqual({
      ok: true,
      redirect: '/autorizar?sig=x',
    });
    email.mockResolvedValueOnce({ data: { redirect: false, token: 'tok' }, error: null });
    expect(await auth.signIn('a@example.com', 'pw')).toEqual({ ok: true });
    email.mockResolvedValueOnce({ data: { redirect: true, url: 'javascript:x' }, error: null });
    expect(await auth.signIn('a@example.com', 'pw')).toEqual({ ok: true });
  });

  it('consent: accept is forwarded; a success without a URL is an error', async () => {
    const consent = vi.fn();
    const auth = createAuthApi({ ...noClient, oauth2: { consent } }, unused);
    consent.mockResolvedValueOnce({
      data: { redirect: true, url: 'https://claude.ai/api/mcp/auth_callback?code=c' },
      error: null,
    });
    expect(await auth.consent(true, 'a=1&sig=x', 'u-1')).toEqual({
      ok: true,
      redirect: 'https://claude.ai/api/mcp/auth_callback?code=c',
    });
    expect(consent).toHaveBeenCalledWith({
      accept: true,
      oauth_query: 'a=1&sig=x',
      fetchOptions: { headers: { 'x-prato-consent-user': 'u-1' } },
    });
    consent.mockResolvedValueOnce({ data: {}, error: null });
    expect(await auth.consent(false, 'q', 'u-1')).toEqual({ ok: false, error: { status: 0 } });
    consent.mockResolvedValueOnce({
      data: null,
      error: { status: 400, code: undefined, message: 'invalid_signature' },
    });
    expect(await auth.consent(true, 'q', 'u-1')).toEqual({
      ok: false,
      error: { status: 400, code: undefined },
    });
    consent.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    expect(await auth.consent(true, 'q', 'u-1')).toEqual({ ok: false, error: 'network' });
  });

  it('parseConsentInfo: 200 strict shape, 400 invalid, 401 signed out, anything else throws', () => {
    expect(parseConsentInfo(200, { ...INFO, scopes: ['prato'], extra: 'x' })).toEqual({
      kind: 'ok',
      info: INFO,
    });
    expect(parseConsentInfo(400, { code: 'OAUTH_REQUEST_INVALID' })).toEqual({ kind: 'invalid' });
    expect(parseConsentInfo(401, null)).toEqual({ kind: 'signedOut' });
    expect(() => parseConsentInfo(500, null)).toThrow(ConsentInfoError);
    for (const bad of [
      null,
      { ...INFO, client: 'known' },
      { ...INFO, client: { host: 'claude.ai', name: 'Claude', known: true } },
      { ...INFO, client: 'toString' },
      { ...INFO, loopback: 'no' },
      { ...INFO, redirectHost: 1 },
    ]) {
      expect(() => parseConsentInfo(200, bad)).toThrow(ConsentInfoError);
    }
  });

  it('consentInfo fetches same-origin with the raw signed query; offline is a NetworkError', async () => {
    const fetchImpl = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(() =>
      Promise.resolve(json(200, INFO)),
    );
    const auth = createAuthApi(noClient, fetchImpl);
    expect(await auth.consentInfo('a=1&sig=x')).toEqual({ kind: 'ok', info: INFO });
    const [url, init] = fetchImpl.mock.calls[0] ?? [];
    expect(url).toBe('/api/oauth/consent-info?a=1&sig=x');
    expect(init?.credentials).toBe('same-origin');
    await expect(
      createAuthApi(noClient, () => Promise.reject(new TypeError('x'))).consentInfo('a'),
    ).rejects.toBeInstanceOf(NetworkError);
    expect(
      await createAuthApi(noClient, () =>
        Promise.resolve(new Response('no', { status: 401 })),
      ).consentInfo('a'),
    ).toEqual({ kind: 'signedOut' });
  });
});
