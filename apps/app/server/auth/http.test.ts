import fc from 'fast-check';
import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import {
  AUTH_PATHS,
  isAuthPath,
  mountAuth,
  PUBLIC_AUTH_CODES,
  publicAuthError,
  resolveAuthConfig,
  validateCredentials,
  VALIDATION_CODES,
} from './http.ts';

const RUNS = { seed: 7, numRuns: 200 };
const SIGN_UP = '/sign-up/email';
const SIGN_IN = '/sign-in/email';
const noGate = () => Promise.resolve();

describe('AUTH_PATHS (AC8)', () => {
  it('is exactly the four routes 011 exposes', () => {
    expect(AUTH_PATHS).toEqual([
      { method: 'POST', path: '/sign-up/email' },
      { method: 'POST', path: '/sign-in/email' },
      { method: 'POST', path: '/sign-out' },
      { method: 'GET', path: '/get-session' },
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
    const app = new Hono().basePath('/api').route('/auth', mountAuth({ handler, gate: noGate }));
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
    const app = new Hono().basePath('/api').route('/auth', mountAuth({ handler, gate }));
    expect((await app.request('/api/auth/get-session')).status).toBe(200);
    expect(order).toEqual(['gate', 'handler']);
    expect((await app.request('/api/auth/nope')).status).toBe(404);
    expect(gate).toHaveBeenCalledTimes(1);

    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const failing = new Hono()
      .basePath('/api')
      .route(
        '/auth',
        mountAuth({ handler, gate: () => Promise.reject(new Error('db down a@example.com')) }),
      );
    const res = await failing.request('/api/auth/get-session');
    expect(spy.mock.calls).toEqual([['auth_internal']]);
    spy.mockRestore();
    expect(res.status).toBe(500);
    expect(handler).toHaveBeenCalledTimes(1);
  });
});
