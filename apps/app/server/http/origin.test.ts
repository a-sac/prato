import fc from 'fast-check';
import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import type { AuthConfig } from '../auth/config.ts';
import {
  checkOrigin,
  type OriginExempt,
  ORIGIN_EXEMPT,
  originGuard,
  SAFE_METHODS,
} from './origin.ts';

const RUNS = { seed: 1011, numRuns: 200 };
const TRUSTED = ['https://prato.example', 'https://preview.prato.example'] as const;
const CONFIG: AuthConfig = {
  environment: 'production',
  secret: 'x'.repeat(32),
  allowedEmails: ['a@example.com'],
  baseURL: TRUSTED[0],
  trustedOrigins: TRUSTED,
};

const safe = fc.constantFrom('GET', 'HEAD', 'OPTIONS');
const unsafe = fc.oneof(
  fc.constantFrom('POST', 'PUT', 'PATCH', 'DELETE', 'post', 'get', 'Get', 'options', 'CONNECT'),
  fc.stringMatching(/^[A-Za-z]{1,10}$/).filter((m) => !SAFE_METHODS.includes(m)),
);
const path = fc.stringMatching(/^\/api(?:\/[a-z0-9%-]{1,8}){0,3}\/?$/);
const anyOrigin = fc.option(
  fc.oneof(
    fc.constantFrom(...TRUSTED, 'null', ''),
    fc.webUrl().map((u) => new URL(u).origin),
  ),
  { nil: undefined },
);
const site = fc.option(fc.constantFrom('same-origin', 'same-site', 'cross-site', 'none', ''), {
  nil: undefined,
});

describe('checkOrigin (pure)', () => {
  it('O1: a safe method always passes', () => {
    fc.assert(
      fc.property(safe, path, anyOrigin, site, (method, p, origin, secFetchSite) => {
        expect(checkOrigin({ method, path: p, origin, secFetchSite }, TRUSTED, [])).toBe('ok');
      }),
      RUNS,
    );
  });

  it('O2: an unsafe method passes iff exempt, or trusted origin and same-origin/absent site', () => {
    const exemptArb = fc.array(fc.record({ method: unsafe, path }), { maxLength: 3 });
    fc.assert(
      fc.property(
        unsafe,
        path,
        anyOrigin,
        site,
        exemptArb,
        (method, p, origin, secFetchSite, exempt: OriginExempt[]) => {
          const isExempt = exempt.some((e) => e.method === method && e.path === p);
          const trusted =
            origin !== undefined &&
            (TRUSTED as readonly string[]).includes(origin) &&
            (secFetchSite === undefined || secFetchSite === 'same-origin');
          expect(checkOrigin({ method, path: p, origin, secFetchSite }, TRUSTED, exempt)).toBe(
            isExempt || trusted ? 'ok' : 'forbidden',
          );
        },
      ),
      RUNS,
    );
  });

  it('O3: mutations of a trusted origin are forbidden', () => {
    const mutate = fc.constantFrom(
      (o: string) => o.replace('https', 'HTTPS'),
      (o: string) => o.replace('https', 'http'),
      (o: string) => `${o}:443`,
      (o: string) => `${o}:8443`,
      (o: string) => `${o}/`,
      (o: string) => o.replace('://', '://evil.'),
      (o: string) => o.replace('://', '://user@'),
      (o: string) => o.toUpperCase(),
      (o: string) => ` ${o}`,
      () => 'null',
    );
    fc.assert(
      fc.property(fc.constantFrom(...TRUSTED), mutate, unsafe, (o, m, method) => {
        const origin = m(o);
        fc.pre(!(TRUSTED as readonly string[]).includes(origin));
        expect(
          checkOrigin(
            { method, path: '/api/me', origin, secFetchSite: 'same-origin' },
            TRUSTED,
            [],
          ),
        ).toBe('forbidden');
      }),
      RUNS,
    );
  });

  it('O4: any method other than exactly GET, HEAD, OPTIONS is guarded', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 10 }), (method) => {
        fc.pre(!SAFE_METHODS.includes(method));
        expect(
          checkOrigin(
            { method, path: '/api/me', origin: undefined, secFetchSite: undefined },
            TRUSTED,
            [],
          ),
        ).toBe('forbidden');
      }),
      RUNS,
    );
  });

  it('exempt paths match exactly: encoded and trailing-slash variants are not exempt', () => {
    const exempt = [{ method: 'POST', path: '/api/auth/oauth2/token' }];
    const at = (p: string) =>
      checkOrigin(
        { method: 'POST', path: p, origin: undefined, secFetchSite: undefined },
        TRUSTED,
        exempt,
      );
    expect(at('/api/auth/oauth2/token')).toBe('ok');
    for (const p of [
      '/api/auth/oauth2/token/',
      '/api/auth/oauth2%2Ftoken',
      '/api/auth/oauth2/%74oken',
      '/API/auth/oauth2/token',
      '/api/auth/oauth2/token;x',
    ]) {
      expect(at(p)).toBe('forbidden');
    }
  });

  it('ORIGIN_EXEMPT is exactly the server-to-server OAuth endpoints (013 AC11)', () => {
    expect(ORIGIN_EXEMPT).toEqual([
      { method: 'POST', path: '/api/auth/oauth2/token' },
      { method: 'POST', path: '/api/auth/oauth2/register' },
      { method: 'POST', path: '/api/auth/oauth2/revoke' },
    ]);
  });
});

describe('originGuard (middleware)', () => {
  function appWith(config: AuthConfig | null) {
    const reached = vi.fn();
    const app = new Hono();
    app.use('*', originGuard(config));
    app.all('*', (c) => {
      reached();
      return c.json({ ok: true });
    });
    return { app, reached };
  }

  it('passes safe methods without an Origin, and trusted unsafe ones', async () => {
    const { app, reached } = appWith(CONFIG);
    expect((await app.request('https://prato.example/api/x')).status).toBe(200);
    const res = await app.request('https://prato.example/api/x', {
      method: 'POST',
      headers: { origin: TRUSTED[0], 'sec-fetch-site': 'same-origin' },
    });
    expect(res.status).toBe(200);
    expect(reached).toHaveBeenCalledTimes(2);
  });

  it.each([
    [{}],
    [{ origin: 'null' }],
    [{ origin: 'https://evil.example' }],
    [{ origin: 'https://prato.example/' }],
    [{ origin: 'http://prato.example' }],
    [{ origin: 'https://prato.example:444' }],
    [{ origin: 'https://x.prato.example' }],
    [{ origin: 'https://prato.example', 'sec-fetch-site': 'cross-site' }],
    [{ origin: 'https://prato.example', 'sec-fetch-site': 'same-site' }],
  ])('rejects an unsafe request with headers %j with 403 before the handler', async (headers) => {
    const { app, reached } = appWith(CONFIG);
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const res = await app.request('https://prato.example/api/x', { method, headers });
      expect(res.status).toBe(403);
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(await res.text()).toBe('{"error":"forbidden_origin"}');
    }
    expect(reached).not.toHaveBeenCalled();
  });

  it('fails closed with 503 on unsafe methods when auth is unconfigured', async () => {
    const { app, reached } = appWith(null);
    const res = await app.request('https://prato.example/api/x', {
      method: 'POST',
      headers: { origin: TRUSTED[0] },
    });
    expect(res.status).toBe(503);
    expect(await res.text()).toBe('{"error":"auth_unconfigured"}');
    expect(reached).not.toHaveBeenCalled();
    expect((await app.request('https://prato.example/api/x')).status).toBe(200);
  });
});
