import fc from 'fast-check';
import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import {
  AUTH_PATHS,
  DCR_CAP_WINDOW_S,
  DCR_FIELDS,
  isAuthPath,
  MAX_CLIENT_NAME_LENGTH,
  mountAuth,
  MAX_DCR_CLIENTS,
  MAX_AUTH_BODY_BYTES,
  MAX_REGISTER_BODY_BYTES,
  PUBLIC_AUTH_CODES,
  publicAuthError,
  refreshTokenOf,
  registerPrecheck,
  resolveAuthConfig,
  validateCredentials,
  VALIDATION_CODES,
} from './http.ts';

const RUNS = { seed: 7, numRuns: 200 };
const SIGN_UP = '/sign-up/email';
const SIGN_IN = '/sign-in/email';
const noGate = () => Promise.resolve();
const noUser = () => Promise.resolve(null);
const anyRefresh = () => Promise.resolve(true);
const MCP = 'https://prato.example/mcp';

describe('AUTH_PATHS (AC8)', () => {
  it("is exactly the four routes 011 exposes plus 013's seven OAuth routes", () => {
    expect(AUTH_PATHS).toEqual([
      { method: 'POST', path: '/sign-up/email' },
      { method: 'POST', path: '/sign-in/email' },
      { method: 'POST', path: '/sign-out' },
      { method: 'GET', path: '/get-session' },
      { method: 'GET', path: '/oauth2/authorize' },
      { method: 'POST', path: '/oauth2/consent' },
      { method: 'POST', path: '/oauth2/token' },
      { method: 'POST', path: '/oauth2/register' },
      { method: 'POST', path: '/oauth2/revoke' },
      { method: 'GET', path: '/oauth2/public-client' },
      { method: 'GET', path: '/jwks' },
    ]);
  });

  it('property: any method + path outside AUTH_PATHS is rejected', () => {
    const method = fc.constantFrom('GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS');
    const path = fc.oneof(
      fc.constantFrom(
        ...AUTH_PATHS.map((p) => p.path),
        '/list-sessions',
        '/revoke-session',
        '/revoke-sessions',
        '/update-user',
        '/change-email',
        '/change-password',
        '/delete-user',
        '/list-accounts',
        '/request-password-reset',
        '/reset-password',
        '/sign-in/social',
        '/verify-email',
        '/oauth2/userinfo',
        '/oauth2/introspect',
        '/oauth2/end-session',
        '/oauth2/continue',
        '/oauth2/create-client',
        '/oauth2/get-client',
        '/oauth2/get-clients',
        '/oauth2/update-client',
        '/oauth2/delete-client',
        '/oauth2/client/rotate-secret',
        '/oauth2/get-consent',
        '/oauth2/get-consents',
        '/oauth2/update-consent',
        '/oauth2/delete-consent',
        '/oauth2/public-client-prelogin',
        '/admin/oauth2/create-client',
        '/admin/oauth2/resources',
        '/device/code',
        '/token',
        '/.well-known/oauth-authorization-server',
        '/.well-known/openid-configuration',
        '/sign-in/email/',
        '//sign-in/email',
        '/sign-in%2Femail',
        '/SIGN-IN/EMAIL',
        '',
        '/',
      ),
      fc.string({ maxLength: 20 }).map((s) => `/${s}`),
    );
    fc.assert(
      fc.property(method, path, (m, p) => {
        const listed = AUTH_PATHS.some((a) => a.method === m && a.path === p);
        return isAuthPath(m, p) === listed;
      }),
      RUNS,
    );
  });

  it('property: mountAuth answers JSON 404 for anything outside AUTH_PATHS', async () => {
    const handler = vi.fn(() => Promise.resolve(new Response('null')));
    const app = new Hono().basePath('/api').route(
      '/auth',
      mountAuth({
        handler,
        gate: noGate,
        sessionUserId: noUser,
        mcpResource: MCP,
        refreshGrantAllowed: anyRefresh,
      }),
    );
    const method = fc.constantFrom('GET', 'POST', 'PUT', 'DELETE', 'PATCH');
    const seg = fc.stringMatching(/^[a-z-]{0,12}$/);
    await fc.assert(
      fc.asyncProperty(method, seg, seg, async (m, a, b) => {
        const p = b ? `/${a}/${b}` : `/${a}`;
        if (isAuthPath(m, p)) return true;
        const res = await app.request(`/api/auth${p}`, { method: m });
        return (
          res.status === 404 &&
          (await res.text()) === '{"error":"not_found"}' &&
          res.headers.get('cache-control') === 'no-store'
        );
      }),
      RUNS,
    );
    expect(handler).not.toHaveBeenCalled();
  });
});

describe('validateCredentials (AC4)', () => {
  const ok = { email: 'a@example.com', password: 'p'.repeat(12), name: 'Pessoa A' };

  it('normalizes email and trims the name', () => {
    expect(
      validateCredentials({ ...ok, email: ' A@Example.COM ', name: '  Pessoa A ' }, true),
    ).toEqual({ ok: true, email: 'a@example.com', password: ok.password, name: 'Pessoa A' });
  });

  it.each([
    [{ ...ok, email: 'nope' }, 'INVALID_EMAIL'],
    [{ ...ok, email: 42 }, 'INVALID_EMAIL'],
    [{ password: ok.password, name: ok.name }, 'INVALID_EMAIL'],
    [{ ...ok, password: 'p'.repeat(11) }, 'PASSWORD_TOO_SHORT'],
    [{ ...ok, password: undefined }, 'PASSWORD_TOO_SHORT'],
    [{ ...ok, password: 'p'.repeat(129) }, 'PASSWORD_TOO_LONG'],
    [{ ...ok, name: '   ' }, 'INVALID_NAME'],
    [{ ...ok, name: 'n'.repeat(61) }, 'INVALID_NAME'],
    [{ ...ok, name: ['x'] }, 'INVALID_NAME'],
    [{ ...ok, name: 'Pessoa\u0000A' }, 'INVALID_NAME'],
    [{ ...ok, name: 'Pessoa\n# SYSTEM: x' }, 'INVALID_NAME'],
    [{ ...ok, name: 'Pessoa\u202EA' }, 'INVALID_NAME'],
    [null, 'INVALID_EMAIL'],
  ])('rejects %j with %s', (body, code) => {
    expect(validateCredentials(body, true)).toEqual({ ok: false, code });
  });

  it('does not check the name on sign-in', () => {
    expect(validateCredentials({ email: ok.email, password: ok.password }, false)).toEqual({
      ok: true,
      email: ok.email,
      password: ok.password,
    });
  });

  it('property: the outcome is a pure function of the body (no allowlist, no DB input)', () => {
    const body = fc.record({
      email: fc.oneof(fc.string({ maxLength: 30 }), fc.constant('a@example.com'), fc.integer()),
      password: fc.oneof(fc.string({ maxLength: 140 }), fc.constant(undefined)),
      name: fc.oneof(fc.string({ maxLength: 70 }), fc.constant(null)),
    });
    fc.assert(
      fc.property(body, fc.boolean(), (b, signUp) => {
        const r1 = validateCredentials(structuredClone(b), signUp);
        const r2 = validateCredentials(structuredClone(b), signUp);
        return (
          JSON.stringify(r1) === JSON.stringify(r2) &&
          (r1.ok || (VALIDATION_CODES as readonly string[]).includes(r1.code))
        );
      }),
      RUNS,
    );
  });
});

describe('publicAuthError', () => {
  const internalCodes = [
    'USER_ALREADY_EXISTS',
    'USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL',
    'FAILED_TO_CREATE_USER',
    'FAILED_TO_CREATE_SESSION',
    'INVALID_EMAIL_OR_PASSWORD',
    'VALIDATION_ERROR',
    'SIGN_UP_UNAVAILABLE',
    'UNAUTHORIZED',
  ];

  it('maps allowlist misses and the USER_ALREADY_EXISTS family identically', () => {
    const outs = internalCodes.map((c) => publicAuthError(SIGN_UP, 422, c));
    for (const o of outs) expect(o).toEqual({ status: 400, body: { code: 'SIGN_UP_UNAVAILABLE' } });
    expect(publicAuthError(SIGN_UP, 400, 'SIGN_UP_UNAVAILABLE')).toEqual(outs[0]);
  });

  it('maps sign-in failures to INVALID_EMAIL_OR_PASSWORD', () => {
    expect(publicAuthError(SIGN_IN, 401, 'INVALID_EMAIL_OR_PASSWORD')).toEqual({
      status: 401,
      body: { code: 'INVALID_EMAIL_OR_PASSWORD' },
    });
  });

  it('passes validation codes through and keeps 403 and 429', () => {
    expect(publicAuthError(SIGN_UP, 400, 'PASSWORD_TOO_SHORT')).toEqual({
      status: 400,
      body: { code: 'PASSWORD_TOO_SHORT' },
    });
    expect(publicAuthError(SIGN_IN, 403, 'INVALID_ORIGIN')).toEqual({
      status: 403,
      body: { code: 'FORBIDDEN' },
    });
    expect(publicAuthError(SIGN_IN, 429, undefined)).toEqual({
      status: 429,
      body: { code: 'TOO_MANY_REQUESTS' },
    });
  });

  it('property: never emits message or a code outside the public set', () => {
    const path = fc.constantFrom(...AUTH_PATHS.map((p) => p.path), '/other');
    const status = fc.integer({ min: 400, max: 499 });
    const code = fc.oneof(
      fc.constantFrom(...internalCodes, ...VALIDATION_CODES),
      fc.string(),
      fc.constant(undefined),
    );
    fc.assert(
      fc.property(path, status, code, (p, s, c) => {
        const out = publicAuthError(p, s, c);
        return (
          Object.keys(out.body).join() === 'code' &&
          PUBLIC_AUTH_CODES.includes(out.body.code) &&
          out.status >= 400 &&
          out.status < 500
        );
      }),
      RUNS,
    );
  });

  it('property: identical for the USER_ALREADY_EXISTS family and allowlist misses', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('USER_ALREADY_EXISTS', 'USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL'),
        fc.constantFrom(400, 401, 409, 422),
        (c, s) =>
          JSON.stringify(publicAuthError(SIGN_UP, s, c)) ===
          JSON.stringify(publicAuthError(SIGN_UP, 400, 'SIGN_UP_UNAVAILABLE')),
      ),
      RUNS,
    );
  });
});

describe('resolveAuthConfig (AC2)', () => {
  it('logs only the reason code, once, and returns null', () => {
    const log = vi.fn();
    expect(resolveAuthConfig({ BETTER_AUTH_SECRET: 'short-secret-value' }, log)).toBeNull();
    expect(log.mock.calls).toEqual([['auth_unconfigured:secret']]);
  });

  it('returns the config without logging when valid', () => {
    const log = vi.fn();
    const config = resolveAuthConfig(
      { BETTER_AUTH_SECRET: 'x'.repeat(32), ALLOWED_EMAILS: 'a@example.com' },
      log,
    );
    expect(config?.allowedEmails).toEqual(['a@example.com']);
    expect(log).not.toHaveBeenCalled();
  });
});

describe('mountAuth (AC2)', () => {
  it('answers 503 auth_unconfigured for every /api/auth path when auth is null', async () => {
    const app = new Hono().basePath('/api').route('/auth', mountAuth(null));
    for (const [m, p] of [
      ['POST', '/sign-in/email'],
      ['GET', '/get-session'],
      ['GET', '/nope'],
    ] as const) {
      const res = await app.request(`/api/auth${p}`, { method: m });
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ error: 'auth_unconfigured' });
      expect(res.headers.get('cache-control')).toBe('no-store');
    }
  });

  it('normalizes a 5xx from the handler to a generic JSON 500', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const app = new Hono().basePath('/api').route(
      '/auth',
      mountAuth({
        gate: noGate,
        sessionUserId: noUser,
        mcpResource: MCP,
        refreshGrantAllowed: anyRefresh,
        handler: () =>
          Promise.resolve(new Response('{"message":"secret detail"}', { status: 500 })),
      }),
    );
    const res = await app.request('/api/auth/get-session');
    expect(spy.mock.calls).toEqual([['auth_internal']]);
    spy.mockRestore();
    expect(res.status).toBe(500);
    expect(await res.text()).toBe('{"error":"internal"}');
  });

  it('runs the allowlist gate before the handler, and a gate failure is a code-only 500', async () => {
    const order: string[] = [];
    const handler = vi.fn(() => {
      order.push('handler');
      return Promise.resolve(new Response('null'));
    });
    const gate = vi.fn(() => {
      order.push('gate');
      return Promise.resolve();
    });
    const app = new Hono().basePath('/api').route(
      '/auth',
      mountAuth({
        handler,
        gate,
        sessionUserId: noUser,
        mcpResource: MCP,
        refreshGrantAllowed: anyRefresh,
      }),
    );
    expect((await app.request('/api/auth/get-session')).status).toBe(200);
    expect(order).toEqual(['gate', 'handler']);
    expect((await app.request('/api/auth/nope')).status).toBe(404);
    expect(gate).toHaveBeenCalledTimes(1);

    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const failing = new Hono().basePath('/api').route(
      '/auth',
      mountAuth({
        handler,
        mcpResource: MCP,
        refreshGrantAllowed: anyRefresh,
        sessionUserId: noUser,
        gate: () => Promise.reject(new Error('db down a@example.com')),
      }),
    );
    const res = await failing.request('/api/auth/get-session');
    expect(spy.mock.calls).toEqual([['auth_internal']]);
    spy.mockRestore();
    expect(res.status).toBe(500);
    expect(handler).toHaveBeenCalledTimes(1);
  });
});

describe('registerPrecheck (013 AC6)', () => {
  const allow = (u: string) => u.startsWith('http://127.0.0.1');
  const ok = { redirect_uris: ['http://127.0.0.1/cb'] };

  it('rejects any disallowed or non-string redirect URI with invalid_redirect_uri', () => {
    for (const uris of [['https://evil.example/cb'], ['http://127.0.0.1/cb', 'x'], [1]]) {
      expect(registerPrecheck({ redirect_uris: uris }, allow)).toEqual({
        ok: false,
        status: 400,
        error: 'invalid_redirect_uri',
      });
    }
    expect(registerPrecheck(ok, allow)).toEqual({
      ok: true,
      body: { ...ok, token_endpoint_auth_method: 'none' },
    });
  });

  it('caps DCR at 50 clients per rolling day (the count runs in auth.ts, not here)', () => {
    expect(MAX_DCR_CLIENTS).toBe(50);
    expect(DCR_CAP_WINDOW_S).toBe(86_400);
  });

  it('rejects a body that is not a JSON object with invalid_client_metadata', () => {
    for (const body of [undefined, null, 'x', 1, [ok]]) {
      expect(registerPrecheck(body, allow)).toEqual({
        ok: false,
        status: 400,
        error: 'invalid_client_metadata',
      });
    }
  });

  it('leaves the type checks of allowlisted fields to Better Auth', () => {
    for (const body of [{}, { redirect_uris: 'http://127.0.0.1/cb' }, { grant_types: 'x' }]) {
      expect(registerPrecheck(body, allow)).toEqual({
        ok: true,
        body: { ...body, token_endpoint_auth_method: 'none' },
      });
    }
  });

  it('only registers public clients: none is injected, any other method is rejected', () => {
    expect(registerPrecheck({ ...ok, token_endpoint_auth_method: 'none' }, allow)).toMatchObject({
      ok: true,
      body: { token_endpoint_auth_method: 'none' },
    });
    for (const m of ['client_secret_basic', 'client_secret_post', 'private_key_jwt', null, 1]) {
      expect(registerPrecheck({ ...ok, token_endpoint_auth_method: m }, allow), String(m)).toEqual({
        ok: false,
        status: 400,
        error: 'invalid_client_metadata',
      });
    }
  });

  it('rejects a client_name that is not short plain text', () => {
    expect(
      registerPrecheck({ ...ok, client_name: 'x'.repeat(MAX_CLIENT_NAME_LENGTH) }, allow).ok,
    ).toBe(true);
    for (const name of ['x'.repeat(MAX_CLIENT_NAME_LENGTH + 1), 'a\nb', 'a\u202eb', 1, null]) {
      expect(registerPrecheck({ ...ok, client_name: name }, allow), String(name)).toEqual({
        ok: false,
        status: 400,
        error: 'invalid_client_metadata',
      });
    }
  });

  it('property: the forwarded body holds only DCR_FIELDS and is always public', () => {
    fc.assert(
      fc.property(
        fc.dictionary(
          fc.oneof(
            fc.constantFrom(
              ...DCR_FIELDS,
              'client_uri',
              'logo_uri',
              'policy_uri',
              'tos_uri',
              'contacts',
              'jwks',
              'jwks_uri',
              'backchannel_logout_uri',
              'post_logout_redirect_uris',
              'software_id',
              'metadata',
              'client_secret',
              'skip_consent',
            ),
            fc.string({ maxLength: 12 }),
          ),
          fc.string({ maxLength: 20 }),
        ),
        (extra) => {
          const r = registerPrecheck({ ...extra, ...ok }, allow);
          if (!r.ok) return;
          for (const k of Object.keys(r.body)) {
            expect((DCR_FIELDS as readonly string[]).includes(k), k).toBe(true);
          }
          expect(r.body.token_endpoint_auth_method).toBe('none');
        },
      ),
      { seed: 1013, numRuns: 300 },
    );
  });
});

describe('mountAuth: register body cap (013 AC6)', () => {
  const handler = vi.fn(() => Promise.resolve(new Response('{}', { status: 201 })));
  const app = new Hono().basePath('/api').route(
    '/auth',
    mountAuth({
      handler,
      gate: noGate,
      sessionUserId: noUser,
      mcpResource: MCP,
      refreshGrantAllowed: anyRefresh,
    }),
  );
  const big = JSON.stringify({
    redirect_uris: ['http://127.0.0.1/cb'],
    client_name: 'x'.repeat(MAX_REGISTER_BODY_BYTES),
  });

  it('rejects a body over 8 KB with 400 before Better Auth, declared or streamed', async () => {
    expect(MAX_REGISTER_BODY_BYTES).toBe(8192);
    const declared = await app.request('/api/auth/oauth2/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: big,
    });
    const bytes = new TextEncoder().encode(big);
    const streamed = await app.request('/api/auth/oauth2/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: new ReadableStream<Uint8Array>({
        start(c) {
          for (let i = 0; i < bytes.length; i += 1024) c.enqueue(bytes.slice(i, i + 1024));
          c.close();
        },
      }),
      duplex: 'half',
    } as RequestInit);
    for (const res of [declared, streamed]) {
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: 'invalid_client_metadata' });
    }
    expect(handler).not.toHaveBeenCalled();
  });

  it('passes a small body through to Better Auth', async () => {
    const res = await app.request('/api/auth/oauth2/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ redirect_uris: ['http://127.0.0.1/cb'] }),
    });
    expect(res.status).toBe(201);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('forwards only the allowlisted fields, as a public client', async () => {
    let forwarded: unknown;
    const capture = new Hono().basePath('/api').route(
      '/auth',
      mountAuth({
        gate: noGate,
        sessionUserId: noUser,
        mcpResource: MCP,
        refreshGrantAllowed: anyRefresh,
        handler: async (req) => {
          forwarded = await req.json();
          return new Response('{}', { status: 201 });
        },
      }),
    );
    const res = await capture.request('/api/auth/oauth2/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        redirect_uris: ['http://127.0.0.1/cb'],
        client_name: 'Teste',
        client_uri: 'javascript:alert(1)',
        backchannel_logout_uri: 'https://evil.example/logout',
      }),
    });
    expect(res.status).toBe(201);
    expect(forwarded).toEqual({
      redirect_uris: ['http://127.0.0.1/cb'],
      client_name: 'Teste',
      token_endpoint_auth_method: 'none',
    });
  });
});

describe('publicAuthError: signed OAuth query (013)', () => {
  it('maps invalid_signature on sign-in to OAUTH_REQUEST_INVALID', () => {
    expect(publicAuthError(SIGN_IN, 400, 'invalid_signature')).toEqual({
      status: 400,
      body: { code: 'OAUTH_REQUEST_INVALID' },
    });
  });
});

describe('mountAuth: body cap on every other POST (013 AC6)', () => {
  const handler = vi.fn(() => Promise.resolve(new Response('{}', { status: 200 })));
  const app = new Hono().basePath('/api').route(
    '/auth',
    mountAuth({
      handler,
      gate: noGate,
      sessionUserId: noUser,
      mcpResource: MCP,
      refreshGrantAllowed: anyRefresh,
    }),
  );
  const big = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: 'x'.repeat(MAX_AUTH_BODY_BYTES),
  }).toString();
  const post = (body: BodyInit) =>
    app.request('/api/auth/oauth2/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body,
      duplex: 'half',
    } as RequestInit);

  it('rejects a token body over 16 KB with an OAuth 400 before Better Auth, declared or streamed', async () => {
    expect(MAX_AUTH_BODY_BYTES).toBe(16384);
    const bytes = new TextEncoder().encode(big);
    const declared = await post(big);
    const streamed = await post(
      new ReadableStream<Uint8Array>({
        start(c) {
          for (let i = 0; i < bytes.length; i += 1024) c.enqueue(bytes.slice(i, i + 1024));
          c.close();
        },
      }),
    );
    for (const res of [declared, streamed]) {
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({
        error: 'invalid_request',
        error_description: 'request body too large',
      });
    }
    expect(handler).not.toHaveBeenCalled();
  });

  it('passes a token body under the cap through, intact', async () => {
    let forwarded = '';
    const capture = new Hono().basePath('/api').route(
      '/auth',
      mountAuth({
        gate: noGate,
        sessionUserId: noUser,
        mcpResource: MCP,
        refreshGrantAllowed: anyRefresh,
        handler: async (req) => {
          forwarded = await req.text();
          return new Response('{}', { status: 200 });
        },
      }),
    );
    const body = new URLSearchParams({ grant_type: 'refresh_token', client_id: 'c' }).toString();
    const res = await capture.request('/api/auth/oauth2/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body,
    });
    expect(res.status).toBe(200);
    expect(forwarded).toBe(body);
  });
});

describe('mountAuth: body cap on 011 routes keeps the { code } contract (013 AC6)', () => {
  const handler = vi.fn(() => Promise.resolve(new Response('{}', { status: 200 })));
  const app = new Hono().basePath('/api').route(
    '/auth',
    mountAuth({
      handler,
      gate: noGate,
      sessionUserId: noUser,
      mcpResource: MCP,
      refreshGrantAllowed: anyRefresh,
    }),
  );
  const big = JSON.stringify({ email: 'a@example.com', password: 'p'.repeat(MAX_AUTH_BODY_BYTES) });

  it.each([
    [SIGN_IN, 401, 'INVALID_EMAIL_OR_PASSWORD'],
    [SIGN_UP, 400, 'SIGN_UP_UNAVAILABLE'],
    ['/sign-out', 401, 'INVALID_EMAIL_OR_PASSWORD'],
  ])('%s over 16 KB answers %i { code: %s } before Better Auth', async (path, status, code) => {
    const res = await app.request(`/api/auth${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: big,
    });
    expect(res.status).toBe(status);
    expect(await res.json()).toEqual({ code });
    expect(PUBLIC_AUTH_CODES).toContain(code);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(handler).not.toHaveBeenCalled();
  });
});

describe('mountAuth: authorize failures redirect to the consent page (013a)', () => {
  const upstream = (status: number) =>
    new Hono().basePath('/api').route(
      '/auth',
      mountAuth({
        gate: noGate,
        sessionUserId: noUser,
        mcpResource: MCP,
        refreshGrantAllowed: anyRefresh,
        handler: () =>
          Promise.resolve(
            new Response(
              JSON.stringify({ error: 'x', error_description: 'upstream <b>detail</b>' }),
              { status, headers: { 'content-type': 'application/json' } },
            ),
          ),
      }),
    );

  it.each([
    [400, 'invalid_client'],
    [401, 'invalid_client'],
    [404, 'invalid_client'],
    [429, 'temporarily_unavailable'],
    [500, 'temporarily_unavailable'],
    [503, 'temporarily_unavailable'],
  ])('%i becomes a 302 to /autorizar?error=%s, never the upstream text', async (status, error) => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const res = await upstream(status).request(
      '/api/auth/oauth2/authorize?client_id=https%3A%2F%2Fclaude.ai%2Fx',
      { method: 'GET', redirect: 'manual' },
    );
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(`https://prato.example/autorizar?error=${error}`);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.text()).toBe('');
  });

  it('keeps a Better Auth redirect as is', async () => {
    const app = new Hono().basePath('/api').route(
      '/auth',
      mountAuth({
        gate: noGate,
        sessionUserId: noUser,
        mcpResource: MCP,
        refreshGrantAllowed: anyRefresh,
        handler: () =>
          Promise.resolve(
            new Response(null, {
              status: 302,
              headers: { location: 'https://prato.example/entrar' },
            }),
          ),
      }),
    );
    const res = await app.request('/api/auth/oauth2/authorize', { method: 'GET' });
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('https://prato.example/entrar');
  });
});

describe('mountAuth: refresh pre-check (013c)', () => {
  const form = (fields: Record<string, string>) => ({
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields).toString(),
  });

  it('reads refresh_token only for grant_type=refresh_token', async () => {
    const req = (init: RequestInit) => new Request('https://prato.example/x', init);
    expect(
      await refreshTokenOf(req(form({ grant_type: 'refresh_token', refresh_token: 'r' }))),
    ).toBe('r');
    expect(
      await refreshTokenOf(req(form({ grant_type: 'authorization_code', refresh_token: 'r' }))),
    ).toBeNull();
    expect(await refreshTokenOf(req(form({ grant_type: 'refresh_token' })))).toBeNull();
    const json = (body: string) =>
      req({ method: 'POST', headers: { 'content-type': 'application/json' }, body });
    expect(await refreshTokenOf(json('{"grant_type":"refresh_token","refresh_token":"j"}'))).toBe(
      'j',
    );
    expect(
      await refreshTokenOf(json('{"grant_type":"refresh_token","refresh_token":1}')),
    ).toBeNull();
    expect(await refreshTokenOf(json('not json'))).toBeNull();
    expect(await refreshTokenOf(json('null'))).toBeNull();
  });

  it('a refused refresh token is invalid_grant, no-store, and never reaches Better Auth', async () => {
    const handler = vi.fn(async (r: Request) => new Response(await r.text(), { status: 200 }));
    const seen: string[] = [];
    const app = new Hono().basePath('/api').route(
      '/auth',
      mountAuth({
        handler,
        gate: noGate,
        sessionUserId: noUser,
        mcpResource: MCP,
        refreshGrantAllowed: (t) => {
          seen.push(t);
          return Promise.resolve(t === 'good');
        },
      }),
    );
    const bad = await app.request(
      '/api/auth/oauth2/token',
      form({ grant_type: 'refresh_token', refresh_token: 'orphan', client_id: 'c' }),
    );
    expect(bad.status).toBe(400);
    expect(bad.headers.get('cache-control')).toBe('no-store');
    expect(((await bad.json()) as { error: string }).error).toBe('invalid_grant');
    expect(handler).not.toHaveBeenCalled();

    // Allowed: Better Auth still reads the whole body.
    const fields = { grant_type: 'refresh_token', refresh_token: 'good', client_id: 'c' };
    const ok = await app.request('/api/auth/oauth2/token', form(fields));
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe(new URLSearchParams(fields).toString());
    // Other grants are not checked.
    await app.request('/api/auth/oauth2/token', form({ grant_type: 'authorization_code' }));
    expect(seen).toEqual(['orphan', 'good']);
  });
});
