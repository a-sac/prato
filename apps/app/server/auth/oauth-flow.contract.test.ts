/**
 * Spec 013 contract tests: the OAuth 2.1 authorization server for MCP, end to end through
 * `app.request()` on PGlite, with stubbed CIMD documents and no network. Each `describe` names
 * the acceptance criterion it demonstrates; ADR-003's checklist maps onto them (AC12).
 */
import { createLocalJWKSet, decodeProtectedHeader, type JSONWebKeySet, jwtVerify } from 'jose';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '../db/test/pglite.ts';
import {
  ACCESS_TOKEN_EXPIRES_IN_S,
  authOptions,
  CODE_EXPIRES_IN_S,
  CONSENT_PAGE,
  LOGIN_PAGE,
  type ClientMetadataFetch,
  REFRESH_TOKEN_EXPIRES_IN_S,
} from './auth.ts';
import { CLAUDE_CALLBACK, CLAUDE_CODE_CIMD_CLIENT_ID } from './oauth-policy.ts';
import {
  authRequest,
  createTestAuthApp,
  nextIp,
  ORIGIN,
  TEST_AUTH_CONFIG,
  USER_A,
} from './test/harness.ts';
import {
  authorize,
  authorizeCode,
  CIMD_CLIENT_ID,
  cimdDocument,
  consent,
  ISSUER,
  LOOPBACK_REDIRECT,
  LOOPBACK_REDIRECT_PORT,
  pkce,
  register,
  registerDcr,
  RESOURCE,
  signedQuery,
  signInWithQuery,
  stubMetadataFetch,
  tokenRequest,
} from './test/oauth-flow.ts';

const TIMEOUT = 60_000;

/**
 * Fake clocks start at the real time (rounded to the minute), not a fixed date: PGlite's wasm
 * timers read the faked `Date`, and a jump of more than 24.8 days from the real clock overflows
 * Node's `setTimeout` into a 1 ms re-arm loop that floods warnings and starves the test run.
 */
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const T0 = Math.floor(Date.now() / MINUTE) * MINUTE;
const clockAt = (offsetMs: number) => new Date(T0 + offsetMs);

interface TokenBody {
  access_token: string;
  token_type: string;
  expires_in: number;
  refresh_token?: string;
  scope: string;
  id_token?: string;
}

async function setup(opts: { onQuery?: (sql: string) => void } = {}) {
  const t = await createTestDb(opts);
  const stub = stubMetadataFetch();
  const h = createTestAuthApp(t.db, {}, { fetchClientMetadata: stub.fetch });
  const res = await h.signUp(USER_A);
  if (res.status !== 200) throw new Error('sign-up failed');
  return { t, h, stub };
}

function codeGrant(flow: Awaited<ReturnType<typeof authorizeCode>>, extra = {}) {
  return {
    grant_type: 'authorization_code',
    code: flow.code,
    code_verifier: flow.verifier,
    redirect_uri: flow.redirectUri,
    client_id: flow.clientId,
    resource: RESOURCE,
    ...extra,
  };
}

function refreshGrant(clientId: string, refreshToken: string) {
  return {
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
    client_id: clientId,
    resource: RESOURCE,
  };
}

async function jwks(app: Awaited<ReturnType<typeof setup>>['h']['app']) {
  const res = await app.request(`${ISSUER}/jwks`);
  return createLocalJWKSet((await res.json()) as JSONWebKeySet);
}

async function accessTokenRows(t: Awaited<ReturnType<typeof setup>>['t']): Promise<number> {
  const [row] = await t.query<{ n: number }>('select count(*)::int as n from oauth_access_token');
  return row?.n ?? -1;
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('AC1 plugins and options', () => {
  const o = authOptions(null as never, TEST_AUTH_CONFIG, () => Promise.resolve(null));
  const provider = o.plugins.find((p) => p.id === 'oauth-provider') as unknown as {
    options: Record<string, unknown>;
  };

  it('registers jwt, mcp (one oauth-provider) and cimd, and disables the JWT /token route', () => {
    expect(o.plugins.map((p) => p.id)).toEqual(['jwt', 'oauth-provider', 'cimd']);
    expect(o.disabledPaths).toEqual(['/token']);
  });

  it('has the prato + offline_access scopes, two grants, the MCP resource and fixed pages', () => {
    expect(provider.options).toMatchObject({
      scopes: ['prato', 'offline_access'],
      grantTypes: ['authorization_code', 'refresh_token'],
      loginPage: LOGIN_PAGE,
      consentPage: CONSENT_PAGE,
      resources: [{ identifier: `${ORIGIN}/mcp`, allowedScopes: ['prato', 'offline_access'] }],
      clientRegistrationDefaultScopes: ['prato', 'offline_access'],
      allowDynamicClientRegistration: true,
      allowUnauthenticatedClientRegistration: true,
      clientRegistrationDefaultApplicationType: 'infer',
    });
    expect(LOGIN_PAGE).toBe('/entrar');
    expect(CONSENT_PAGE).toBe('/autorizar');
  });

  it('uses 1 h access, 30-day refresh, 10 min codes and strict rotation', () => {
    expect(provider.options).toMatchObject({
      accessTokenExpiresIn: 3600,
      refreshTokenExpiresIn: 30 * 24 * 3600,
      codeExpiresIn: 600,
      refreshTokenReuseInterval: 0,
    });
    expect([ACCESS_TOKEN_EXPIRES_IN_S, REFRESH_TOKEN_EXPIRES_IN_S, CODE_EXPIRES_IN_S]).toEqual([
      3600,
      30 * 24 * 3600,
      600,
    ]);
  });

  it('trusts no client: no cached trusted clients and no skip_consent anywhere', () => {
    expect(provider.options.cachedTrustedClients).toBeUndefined();
    expect(JSON.stringify(provider.options)).not.toContain('skipConsent');
  });

  it(
    'stores the JWKS private key encrypted, never as a plain JWK',
    async () => {
      const { t, h } = await setup();
      await h.app.request(`${ISSUER}/jwks`);
      const rows = await t.query<{ private_key: string }>('select private_key from auth_jwks');
      expect(rows.length).toBeGreaterThan(0);
      for (const r of rows) {
        expect(r.private_key.startsWith('{')).toBe(false);
        expect(r.private_key).not.toContain('"d"');
      }
    },
    TIMEOUT,
  );
});

describe('AC2 + AC3 discovery (ADR-003: CIMD, PKCE S256, < 10 s)', () => {
  let ctx: Awaited<ReturnType<typeof setup>>;
  const queries: string[] = [];

  beforeAll(async () => {
    ctx = await setup({ onQuery: (sql) => queries.push(sql) });
    await ctx.h.auth().$context;
  }, TIMEOUT);

  it('serves RFC 8414 metadata for the issuer path', async () => {
    const res = await ctx.h.app.request(
      `${ORIGIN}/.well-known/oauth-authorization-server/api/auth`,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      issuer: ISSUER,
      authorization_endpoint: `${ISSUER}/oauth2/authorize`,
      token_endpoint: `${ISSUER}/oauth2/token`,
      registration_endpoint: `${ISSUER}/oauth2/register`,
      revocation_endpoint: `${ISSUER}/oauth2/revoke`,
      jwks_uri: `${ISSUER}/jwks`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
    });
    expect(body.scopes_supported).toEqual(expect.arrayContaining(['prato', 'offline_access']));
    expect(body.scopes_supported).not.toContain('openid');
    expect(body.token_endpoint_auth_methods_supported).toContain('none');
    expect(body).not.toHaveProperty('userinfo_endpoint');
    expect(body).not.toHaveProperty('introspection_endpoint');
  });

  it('matches what Better Auth itself would advertise (parity)', async () => {
    const own = (await (
      await ctx.h.app.request(`${ORIGIN}/.well-known/oauth-authorization-server/api/auth`)
    ).json()) as Record<string, unknown>;
    const ba: Record<string, unknown> = { ...(await ctx.h.auth().api.getOAuthServerConfig()) };
    for (const [key, value] of Object.entries(own)) {
      if (key === 'token_endpoint_auth_methods_supported') {
        expect(ba[key]).toEqual(expect.arrayContaining(value as string[]));
      } else {
        expect(ba[key], key).toEqual(value);
      }
    }
  });

  it('has no OIDC discovery and 404s any other well-known path as JSON', async () => {
    for (const p of [
      '/.well-known/openid-configuration/api/auth',
      '/.well-known/openid-configuration',
      '/.well-known/oauth-authorization-server',
      '/.well-known/oauth-protected-resource/other',
      '/.well-known/assetlinks.json',
    ]) {
      const res = await ctx.h.app.request(`${ORIGIN}${p}`);
      expect(res.status, p).toBe(404);
      expect(res.headers.get('content-type'), p).toContain('application/json');
      expect(await res.json()).toEqual({ error: 'not_found' });
    }
  });

  it('serves the same protected-resource metadata at both RFC 9728 paths', async () => {
    const bodies = [];
    for (const p of [
      '/.well-known/oauth-protected-resource',
      '/.well-known/oauth-protected-resource/mcp',
    ]) {
      const res = await ctx.h.app.request(`${ORIGIN}${p}`);
      expect(res.status).toBe(200);
      bodies.push(await res.json());
    }
    expect(bodies[0]).toEqual(bodies[1]);
    expect(bodies[0]).toEqual({
      resource: `${ORIGIN}/mcp`,
      authorization_servers: [ISSUER],
      scopes_supported: ['prato'],
      bearer_methods_supported: ['header'],
      resource_name: 'Prato',
    });
  });

  it('metadata is cacheable, cookie-free, CORS-free and makes zero DB queries', async () => {
    queries.length = 0;
    for (const p of [
      '/.well-known/oauth-authorization-server/api/auth',
      '/.well-known/oauth-protected-resource',
      '/.well-known/oauth-protected-resource/mcp',
    ]) {
      const res = await ctx.h.app.request(`${ORIGIN}${p}`, {
        headers: { origin: 'https://claude.ai', cookie: 'x=1' },
      });
      expect(res.headers.get('cache-control')).toBe('public, max-age=300');
      expect(res.headers.get('set-cookie')).toBeNull();
      expect(res.headers.get('access-control-allow-origin')).toBeNull();
    }
    expect(queries).toEqual([]);
  });
});

describe('AC6 clients', () => {
  let ctx: Awaited<ReturnType<typeof setup>>;
  beforeAll(async () => {
    ctx = await setup();
  }, TIMEOUT);

  it('rejects a CIMD client outside claude.ai as an unknown client: 302 to /autorizar?error=invalid_client, host logged once', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const res = await authorize(ctx.h.app, {
      clientId: 'https://evil.example/oauth/client?x=secret',
      redirectUri: CLAUDE_CALLBACK,
    });
    expect(res.status).toBe(302);
    const location = new URL(res.headers.get('location') ?? '');
    expect(`${location.origin}${location.pathname}`).toBe(`${ORIGIN}${CONSENT_PAGE}`);
    expect(location.searchParams.get('error')).toBe('invalid_client');
    expect(spy.mock.calls).toEqual([['{"code":"cimd_host_rejected","host":"evil.example"}']]);
    expect(ctx.stub.urls).not.toContain('https://evil.example/oauth/client?x=secret');
  });

  it('logs at most 253 characters of an attacker-chosen host', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const host = `${'a'.repeat(60)}.`.repeat(10) + 'example';
    const res = await authorize(ctx.h.app, {
      clientId: `https://${host}/client`,
      redirectUri: CLAUDE_CALLBACK,
    });
    expect(res.status).toBe(302);
    expect(spy.mock.calls).toEqual([
      [JSON.stringify({ code: 'cimd_host_rejected', host: host.slice(0, 253) })],
    ]);
  });

  it('DCR: rejects a disallowed redirect URI before Better Auth (400 invalid_redirect_uri)', async () => {
    for (const uri of ['https://evil.example/cb', 'http://127.0.0.1/cb?x=1', 'http://127.1/cb']) {
      const res = await register(ctx.h.app, {
        redirect_uris: [LOOPBACK_REDIRECT, uri],
        token_endpoint_auth_method: 'none',
      });
      expect(res.status, uri).toBe(400);
      expect(await res.json()).toEqual({ error: 'invalid_redirect_uri' });
    }
    const [row] = await ctx.t.query<{ n: number }>('select count(*)::int as n from oauth_client');
    expect(row?.n).toBe(0);
  });

  it(
    'DCR: answers 503 temporarily_unavailable once 50 DCR clients were created in the last day (CIMD and older clients do not count)',
    async () => {
      const c = await setup();
      await c.t.query(
        `insert into oauth_client (client_id, redirect_uris, created_at)
         select 'dcr-' || g, array['http://127.0.0.1/callback'], now() from generate_series(1, 49) g`,
      );
      await c.t.query(
        `insert into oauth_client (client_id, redirect_uris, created_at)
         select 'old-' || g, array['http://127.0.0.1/callback'], now() - interval '25 hours'
         from generate_series(1, 60) g`,
      );
      await c.t.query(
        `insert into oauth_client (client_id, redirect_uris, created_at)
         values ('https://claude.ai/oauth/other', array['${CLAUDE_CALLBACK}'], now())`,
      );
      expect((await register(c.h.app, dcrBody())).status).toBe(201);
      const res = await register(c.h.app, dcrBody());
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ error: 'temporarily_unavailable' });
      expect(res.headers.get('cache-control')).toBe('no-store');
      // A day later the oldest registrations age out and DCR opens again.
      await c.t.query(`update oauth_client set created_at = now() - interval '25 hours'
                       where client_id like 'dcr-%'`);
      expect((await register(c.h.app, dcrBody())).status).toBe(201);
    },
    TIMEOUT,
  );

  it(
    'DCR: at most 5 registrations per 60 s per IP, and throttled requests never run the cap COUNT',
    async () => {
      const counts: string[] = [];
      const c = await setup({
        onQuery: (q) => {
          if (/count\(/i.test(q) && q.includes('"oauth_client"')) counts.push(q);
        },
      });
      const ip = nextIp();
      const statuses = [];
      for (let i = 0; i < 7; i++) statuses.push((await register(c.h.app, dcrBody(), ip)).status);
      expect(statuses).toEqual([201, 201, 201, 201, 201, 429, 429]);
      expect(counts).toHaveLength(5);
    },
    TIMEOUT,
  );
});

function dcrBody() {
  return {
    redirect_uris: [LOOPBACK_REDIRECT],
    token_endpoint_auth_method: 'none',
    client_name: 'Cliente DCR de teste',
  };
}

describe('AC6 CIMD fetch budget: disallowed ids never fetch', () => {
  it(
    'after 30 other claude.ai paths and 120 rejected hosts, a refresh on an expired cache still succeeds',
    async () => {
      vi.useFakeTimers({ toFake: ['Date'], now: clockAt(0) });
      const { h, stub } = await setup();
      const flow = await authorizeCode(h.app, USER_A);
      const first = (await (await tokenRequest(h.app, codeGrant(flow))).json()) as TokenBody;

      // The stub document (max-age=300) is stale: the next resolution of the client fetches it.
      vi.setSystemTime(clockAt(10 * MINUTE));
      const before = stub.urls.length;
      const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const attack = [
        ...Array.from({ length: 30 }, (_, i) => `https://claude.ai/x/${String(i)}`),
        ...Array.from({ length: 120 }, (_, i) => `https://host-${String(i)}.example/client`),
      ];
      const errors: string[] = [];
      for (const clientId of attack) {
        const res = await authorize(h.app, { clientId, redirectUri: CLAUDE_CALLBACK });
        const location = new URL(res.headers.get('location') ?? '', ORIGIN);
        errors.push(`${String(res.status)} ${location.searchParams.get('error') ?? ''}`);
      }
      const fetchedDuringAttack = stub.urls.slice(before);

      const res = await tokenRequest(h.app, refreshGrant(flow.clientId, first.refresh_token ?? ''));
      expect(res.status).toBe(200);
      expect(stub.urls.slice(before)).toEqual([CIMD_CLIENT_ID]);
      // Every attack request was an unknown client to Better Auth, before any fetch or permit.
      expect(new Set(errors)).toEqual(new Set(['302 invalid_client']));
      expect(fetchedDuringAttack).toEqual([]);
      expect(spy).toHaveBeenCalledTimes(attack.length);
    },
    TIMEOUT,
  );
});

/** Scenario A/B transport: the real client's document with `cacheControl`; Claude Code's 404s. */
function pinnedStub(cacheControl: string) {
  const urls: string[] = [];
  const fetch: ClientMetadataFetch = (input) => {
    const url = input instanceof Request ? input.url : String(input);
    urls.push(url);
    return Promise.resolve(
      url === CIMD_CLIENT_ID
        ? new Response(JSON.stringify(cimdDocument()), {
            status: 200,
            headers: { 'content-type': 'application/json', 'cache-control': cacheControl },
          })
        : new Response('not found', { status: 404 }),
    );
  };
  return { fetch, urls };
}

describe('AC6 CIMD fetch budget: pinned ids fetch a bounded number of times', () => {
  async function run(cacheControl: string, attackId: string, redirectUri: string) {
    vi.useFakeTimers({ toFake: ['Date'], now: clockAt(0) });
    const t = await createTestDb();
    const stub = pinnedStub(cacheControl);
    const h = createTestAuthApp(t.db, {}, { fetchClientMetadata: stub.fetch });
    if ((await h.signUp(USER_A)).status !== 200) throw new Error('sign-up failed');
    const flow = await authorizeCode(h.app, USER_A);
    const first = (await (await tokenRequest(h.app, codeGrant(flow))).json()) as TokenBody;

    // Every cache entry has expired: the real client's next resolution fetches its document.
    vi.setSystemTime(clockAt(90 * MINUTE));
    const before = stub.urls.length;
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const locations = new Set<string>();
    for (let i = 0; i < 30; i++) {
      // Spaced 1.5 s apart: all 30 within one budget minute.
      vi.setSystemTime(clockAt(90 * MINUTE + i * 1500));
      const res = await authorize(h.app, { clientId: attackId, redirectUri });
      expect(res.status).toBe(302);
      const location = new URL(res.headers.get('location') ?? '', ORIGIN);
      locations.add(`${location.pathname}?${location.searchParams.get('error') ?? ''}`);
    }
    const fetchedDuringAttack = stub.urls.slice(before);
    const res = await tokenRequest(h.app, refreshGrant(flow.clientId, first.refresh_token ?? ''));
    return { res, fetchedDuringAttack, locations, all: stub.urls.slice(before) };
  }

  it(
    "A: 30 authorizes naming Claude Code's (failing) document fetch it once; the real refresh succeeds",
    async () => {
      const { res, fetchedDuringAttack, locations } = await run(
        'max-age=300',
        CLAUDE_CODE_CIMD_CLIENT_ID,
        LOOPBACK_REDIRECT,
      );
      expect(fetchedDuringAttack).toEqual([CLAUDE_CODE_CIMD_CLIENT_ID]);
      expect([...locations].every((l) => l.startsWith(`${CONSENT_PAGE}?`))).toBe(true);
      expect(res.status).toBe(200);
    },
    TIMEOUT,
  );

  it.each(['no-store', 'no-cache', 'private, max-age=600', 'max-age=0'])(
    'B: the real document served "%s": 30 anonymous authorizes fetch it once; the refresh succeeds',
    async (cacheControl) => {
      const { res, fetchedDuringAttack, all } = await run(
        cacheControl,
        CIMD_CLIENT_ID,
        CLAUDE_CALLBACK,
      );
      expect(fetchedDuringAttack).toEqual([CIMD_CLIENT_ID]);
      expect(res.status).toBe(200);
      expect(all).toEqual([CIMD_CLIENT_ID]);
    },
    TIMEOUT,
  );
});

describe('AC6 CIMD stale-if-error: a stored client survives a transient document failure', () => {
  it(
    'with the document answering 503 after the cache expired, refreshes keep working and fetch once a minute at most',
    async () => {
      vi.useFakeTimers({ toFake: ['Date'], now: clockAt(0) });
      const t = await createTestDb();
      const stub = pinnedStub('max-age=300');
      let down = false;
      const fetch: ClientMetadataFetch = (input, init) =>
        down
          ? (stub.urls.push(input instanceof Request ? input.url : input.toString()),
            new Response('down', { status: 503 }))
          : stub.fetch(input, init);
      const h = createTestAuthApp(t.db, {}, { fetchClientMetadata: fetch });
      if ((await h.signUp(USER_A)).status !== 200) throw new Error('sign-up failed');
      const flow = await authorizeCode(h.app, USER_A);
      let token = (await (await tokenRequest(h.app, codeGrant(flow))).json()) as TokenBody;

      down = true;
      vi.setSystemTime(clockAt(90 * MINUTE));
      const before = stub.urls.length;
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      for (let i = 0; i < 3; i++) {
        vi.setSystemTime(clockAt(90 * MINUTE + i * 10_000));
        const res = await tokenRequest(
          h.app,
          refreshGrant(flow.clientId, token.refresh_token ?? ''),
        );
        expect(res.status).toBe(200);
        token = (await res.json()) as TokenBody;
      }
      expect(stub.urls.slice(before)).toEqual([CIMD_CLIENT_ID]);
    },
    TIMEOUT,
  );
});

const FORM = 'application/x-www-form-urlencoded';
const b64url = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
const basic = (raw: string) => `Basic ${Buffer.from(raw).toString('base64')}`;

/** One anonymous request naming `id`, however it is encoded, on the token or revoke endpoint. */
type AttackVector = (id: string) => {
  headers?: Record<string, string>;
  form: Record<string, string>;
};

/**
 * Encodings of a client id that an HTTP-level pre-check can misread but Better Auth resolves
 * (security re-review of 013 AC6): each one used to spend the CIMD fetch budget.
 */
const ATTACK_VECTORS: Record<string, AttackVector> = {
  'plain form client_id': (id) => ({ form: { client_id: id } }),
  'form with a "json" charset': (id) => ({
    headers: { 'content-type': `${FORM}; charset=json` },
    form: { client_id: id },
  }),
  'Basic with a trailing char after the padding': (id) => ({
    headers: {
      authorization: `${basic(`${encodeURIComponent(id)}:s`).replace(/=+$/, '')}=!`,
    },
    form: {},
  }),
  "Basic id prefixed with '+'": (id) => ({
    headers: { authorization: basic(`+${encodeURIComponent(id)}:s`) },
    form: {},
  }),
  'Basic id with an invalid percent escape': (id) => ({
    headers: { authorization: basic(`${encodeURIComponent(id)}%zz:s`) },
    form: {},
  }),
  'client_assertion with an array sub': (id) => ({
    form: {
      client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
      client_assertion: `${b64url({ alg: 'ES256' })}.${b64url({ sub: [id], iss: [id], aud: ISSUER, exp: 4_102_444_800 })}.c2ln`,
    },
  }),
};

const ATTACK_ENDPOINTS: Record<string, Record<string, string>> = {
  '/oauth2/token': { grant_type: 'refresh_token', refresh_token: 'nao-existe' },
  '/oauth2/revoke': { token: 'nao-existe' },
};

describe('AC6 CIMD fetch budget: policy enforced at client resolution, whatever the encoding', () => {
  const cases = Object.entries(ATTACK_ENDPOINTS).flatMap(([path, base]) =>
    Object.entries(ATTACK_VECTORS).map(([name, vector]) => ({ path, base, name, vector })),
  );
  it.each(cases)(
    '$path, $name: 30 disallowed claude.ai ids fetch nothing and the real refresh still succeeds',
    async ({ path, base, vector }) => {
      vi.useFakeTimers({ toFake: ['Date'], now: clockAt(0) });
      const { h, stub } = await setup();
      const flow = await authorizeCode(h.app, USER_A);
      const first = (await (await tokenRequest(h.app, codeGrant(flow))).json()) as TokenBody;
      vi.setSystemTime(clockAt(10 * MINUTE));
      const before = stub.urls.length;
      vi.spyOn(console, 'error').mockImplementation(() => undefined);

      const statuses = new Set<number>();
      for (let i = 0; i < 30; i++) {
        const { headers = {}, form } = vector(`https://claude.ai/x/${String(i)}`);
        const res = await h.app.request(`${ISSUER}${path}`, {
          method: 'POST',
          headers: {
            'content-type': FORM,
            'x-forwarded-for': nextIp(),
            accept: 'application/json',
            ...headers,
          },
          body: new URLSearchParams({ ...base, ...form }).toString(),
        });
        statuses.add(res.status);
      }
      expect([...statuses].every((s) => s >= 400 && s < 500 && s !== 429)).toBe(true);
      expect(stub.urls.slice(before)).toEqual([]);

      const res = await tokenRequest(h.app, refreshGrant(flow.clientId, first.refresh_token ?? ''));
      expect(res.status).toBe(200);
      expect(stub.urls.slice(before)).toEqual([CIMD_CLIENT_ID]);
    },
    TIMEOUT,
  );
});

describe('AC7 CIMD flow (ADR-003: form token endpoint, aud = MCP URL)', () => {
  let ctx: Awaited<ReturnType<typeof setup>>;
  beforeAll(async () => {
    ctx = await setup();
  }, TIMEOUT);

  it(
    'authorize → sign-in → consent → token issues a resource-bound at+jwt for A',
    async () => {
      const { app } = ctx.h;
      const p = pkce();
      // 1. No session: 302 to the login page with a signed query.
      const login = await authorize(app, {
        clientId: CIMD_CLIENT_ID,
        redirectUri: CLAUDE_CALLBACK,
        pkce: p,
        state: 'estado-xyz',
      });
      expect(login.status).toBe(302);
      const loginUrl = new URL(login.headers.get('location') ?? '', ORIGIN);
      expect(loginUrl.origin + loginUrl.pathname).toBe(`${ORIGIN}${LOGIN_PAGE}`);
      expect(loginUrl.searchParams.get('sig')).toBeTruthy();
      expect(ctx.stub.urls).toEqual([CIMD_CLIENT_ID]);

      // 2. Sign-in with the signed query continues to the consent page.
      const signIn = await signInWithQuery(app, USER_A, signedQuery(login.headers.get('location')));
      expect(signIn.res.status).toBe(200);
      expect(signIn.cookie).toBeTruthy();
      const consentUrl = new URL((signIn.body as { url: string }).url, ORIGIN);
      expect(consentUrl.pathname).toBe(CONSENT_PAGE);
      expect(consentUrl.searchParams.get('sig')).toBeTruthy();

      // 3. Consent returns the callback with code, the same state and iss.
      const res = await consent(app, signIn.cookie ?? '', consentUrl.search.slice(1));
      expect(res.status).toBe(200);
      const cb = new URL(((await res.json()) as { url: string }).url);
      expect(cb.origin + cb.pathname).toBe(CLAUDE_CALLBACK);
      expect(cb.searchParams.get('state')).toBe('estado-xyz');
      expect(cb.searchParams.get('iss')).toBe(ISSUER);
      const code = cb.searchParams.get('code') ?? '';
      expect(code).not.toBe('');

      // 4. Form-encoded token request with no secret.
      const tok = await tokenRequest(app, {
        grant_type: 'authorization_code',
        code,
        code_verifier: p.verifier,
        redirect_uri: CLAUDE_CALLBACK,
        client_id: CIMD_CLIENT_ID,
        resource: RESOURCE,
      });
      expect(tok.status).toBe(200);
      expect(tok.headers.get('cache-control')).toBe('no-store');
      const body = (await tok.json()) as TokenBody;
      expect(body).toMatchObject({ token_type: 'Bearer', expires_in: 3600 });
      expect(body.refresh_token).toEqual(expect.any(String));
      expect(body.scope.split(' ')).toEqual(expect.arrayContaining(['prato', 'offline_access']));
      expect(body).not.toHaveProperty('id_token');

      // 5. The access token: at+jwt, bound to the MCP resource, A's id, no identity claims.
      expect(decodeProtectedHeader(body.access_token).typ).toBe('at+jwt');
      const { payload } = await jwtVerify(body.access_token, await jwks(app), {
        issuer: ISSUER,
        audience: RESOURCE,
        typ: 'at+jwt',
      });
      const [a] = await ctx.t.query<{ id: string }>(
        `select id from auth_user where email = '${USER_A.email}'`,
      );
      expect(payload.aud).toBe(RESOURCE);
      expect(payload.sub).toBe(a?.id);
      expect(payload.azp).toBe(CIMD_CLIENT_ID);
      expect(String(payload.scope).split(' ')).toContain('prato');
      expect((payload.exp ?? 0) - (payload.iat ?? 0)).toBe(3600);
      const json = JSON.stringify(payload);
      expect(json).not.toContain(USER_A.email);
      expect(json).not.toContain(USER_A.name);
      for (const k of ['email', 'name', 'email_verified', 'picture']) {
        expect(payload).not.toHaveProperty(k);
      }
      // Every token is a JWT: no opaque access token row is ever written.
      expect(await accessTokenRows(ctx.t)).toBe(0);
    },
    TIMEOUT,
  );

  it(
    'asks for consent on every authorization, even with a remembered consent and a session',
    async () => {
      const flow = await authorizeCode(ctx.h.app, USER_A);
      const again = await authorize(
        ctx.h.app,
        { clientId: CIMD_CLIENT_ID, redirectUri: CLAUDE_CALLBACK, extra: { prompt: 'none' } },
        flow.cookie,
      );
      expect(again.status).toBe(302);
      const loc = new URL(again.headers.get('location') ?? '', ORIGIN);
      expect(loc.pathname).toBe(CONSENT_PAGE);
      expect(loc.searchParams.get('code')).toBeNull();
    },
    TIMEOUT,
  );
});

describe('AC8 rejections issue no token (ADR-003: PKCE S256)', () => {
  let ctx: Awaited<ReturnType<typeof setup>>;
  let cookie: string;
  beforeAll(async () => {
    ctx = await setup();
    cookie = (await authorizeCode(ctx.h.app, USER_A)).cookie;
  }, TIMEOUT);

  function callbackError(res: Response): URL {
    expect(res.status).toBe(302);
    const loc = new URL(res.headers.get('location') ?? '');
    expect(loc.searchParams.get('code')).toBeNull();
    return loc;
  }

  it('a missing code_challenge or the plain method', async () => {
    const missing = callbackError(
      await authorize(
        ctx.h.app,
        { clientId: CIMD_CLIENT_ID, redirectUri: CLAUDE_CALLBACK, pkce: null },
        cookie,
      ),
    );
    expect(missing.searchParams.get('error')).toBe('invalid_request');
    const plain = callbackError(
      await authorize(
        ctx.h.app,
        { clientId: CIMD_CLIENT_ID, redirectUri: CLAUDE_CALLBACK, method: 'plain' },
        cookie,
      ),
    );
    expect(plain.searchParams.get('error')).toBe('invalid_request');
  });

  it('a resource other than the MCP URL gives invalid_target', async () => {
    const loc = callbackError(
      await authorize(
        ctx.h.app,
        {
          clientId: CIMD_CLIENT_ID,
          redirectUri: CLAUDE_CALLBACK,
          resource: 'https://prato.example/other',
        },
        cookie,
      ),
    );
    expect(loc.searchParams.get('error')).toBe('invalid_target');
  });

  it(
    'a missing resource still yields an at+jwt bound to the MCP URL, and no opaque token row',
    async () => {
      const flow = await authorizeCode(ctx.h.app, USER_A, { resource: null });
      const grant: Record<string, string> = codeGrant(flow);
      delete grant.resource;
      const tok = await tokenRequest(ctx.h.app, grant);
      expect(tok.status).toBe(200);
      const body = (await tok.json()) as TokenBody;
      expect(decodeProtectedHeader(body.access_token).typ).toBe('at+jwt');
      const keys = await jwks(ctx.h.app);
      const { payload } = await jwtVerify(body.access_token, keys, {
        issuer: ISSUER,
        audience: RESOURCE,
        typ: 'at+jwt',
      });
      expect(payload.aud).toBe(RESOURCE);

      const refresh: Record<string, string> = refreshGrant(flow.clientId, body.refresh_token ?? '');
      delete refresh.resource;
      const r = await tokenRequest(ctx.h.app, refresh);
      expect(r.status).toBe(200);
      const refreshed = (await r.json()) as TokenBody;
      expect(decodeProtectedHeader(refreshed.access_token).typ).toBe('at+jwt');
      const second = await jwtVerify(refreshed.access_token, keys, {
        issuer: ISSUER,
        audience: RESOURCE,
      });
      expect(second.payload.aud).toBe(RESOURCE);
      expect(await accessTokenRows(ctx.t)).toBe(0);
    },
    TIMEOUT,
  );

  it('a redirect_uri not in the document never redirects there (ADR-003: exact redirect)', async () => {
    for (const uri of [
      'https://evil.example/cb',
      `${CLAUDE_CALLBACK}/`,
      'http://127.0.0.1:51234/callback',
    ]) {
      const res = await authorize(
        ctx.h.app,
        { clientId: CIMD_CLIENT_ID, redirectUri: uri },
        cookie,
      );
      const loc = res.headers.get('location') ?? '';
      // AC5: lands on the SPA's `/autorizar` invalid state (index.html fallback), not on
      // `/api/auth/error`, which is a bare JSON 404 behind the path allowlist.
      const landing = new URL(loc);
      expect(landing.origin + landing.pathname, uri).toBe(`${ORIGIN}/autorizar`);
      expect(landing.pathname.startsWith('/api/'), uri).toBe(false);
      expect(landing.searchParams.get('error'), uri).toBe('invalid_redirect');
      expect(loc).not.toContain('code=');
    }
  });

  it('a wrong verifier gives invalid_grant', async () => {
    const flow = await authorizeCode(ctx.h.app, USER_A);
    const res = await tokenRequest(ctx.h.app, codeGrant(flow, { code_verifier: pkce().verifier }));
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe('invalid_grant');
  });

  it(
    'code reuse gives invalid_grant and revokes the tokens issued from that code',
    async () => {
      const flow = await authorizeCode(ctx.h.app, USER_A);
      const first = (await (await tokenRequest(ctx.h.app, codeGrant(flow))).json()) as TokenBody;
      const reuse = await tokenRequest(ctx.h.app, codeGrant(flow));
      expect(reuse.status).toBe(400);
      expect(((await reuse.json()) as { error: string }).error).toBe('invalid_grant');
      const refresh = await tokenRequest(
        ctx.h.app,
        refreshGrant(flow.clientId, first.refresh_token ?? ''),
      );
      expect(refresh.status).toBe(400);
      expect(((await refresh.json()) as { error: string }).error).toBe('invalid_grant');
    },
    TIMEOUT,
  );

  it('a tampered oauth_query gives invalid_signature (consent) and no session (sign-in)', async () => {
    const login = await authorize(ctx.h.app, {
      clientId: CIMD_CLIENT_ID,
      redirectUri: CLAUDE_CALLBACK,
      state: 'estado-1',
    });
    const tampered = signedQuery(login.headers.get('location')).replace('estado-1', 'estado-2');
    const res = await consent(ctx.h.app, cookie, tampered);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: 'invalid_signature' });
    const signIn = await signInWithQuery(ctx.h.app, USER_A, tampered);
    expect(signIn.res.status).toBe(400);
    expect(signIn.body).toEqual({ code: 'OAUTH_REQUEST_INVALID' });
    expect(signIn.cookie).toBeNull();
  });

  it('consent names its user: a mismatching or missing x-prato-consent-user is a 409 with no code', async () => {
    const login = await authorize(
      ctx.h.app,
      { clientId: CIMD_CLIENT_ID, redirectUri: CLAUDE_CALLBACK, state: 's-409' },
      cookie,
    );
    const query = signedQuery(login.headers.get('location'));
    for (const header of ['id-of-someone-else', null]) {
      const res = await consent(ctx.h.app, cookie, query, true, ORIGIN, header);
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ code: 'CONSENT_USER_MISMATCH' });
    }
    // Nothing was consumed: the matching header on the same request still works.
    const ok = await consent(ctx.h.app, cookie, query);
    expect(ok.status).toBe(200);
    expect(
      new URL(((await ok.json()) as { url: string }).url).searchParams.get('code'),
    ).toBeTruthy();
  });

  it('accept:false redirects with access_denied and no code', async () => {
    const res = await authorize(
      ctx.h.app,
      { clientId: CIMD_CLIENT_ID, redirectUri: CLAUDE_CALLBACK, state: 's-deny' },
      cookie,
    );
    const denied = await consent(
      ctx.h.app,
      cookie,
      signedQuery(res.headers.get('location')),
      false,
    );
    expect(denied.status).toBe(200);
    const cb = new URL(((await denied.json()) as { url: string }).url);
    expect(cb.searchParams.get('error')).toBe('access_denied');
    expect(cb.searchParams.get('state')).toBe('s-deny');
    expect(cb.searchParams.get('code')).toBeNull();
  });
});

describe('AC9 refresh (ADR-003: refresh rotation)', () => {
  it(
    'rotates, detects reuse (family revoked), survives sign-out and expires after 30 idle days',
    async () => {
      vi.useFakeTimers({ toFake: ['Date'], now: clockAt(0) });
      const { t, h } = await setup();
      const flow = await authorizeCode(h.app, USER_A);
      const first = (await (await tokenRequest(h.app, codeGrant(flow))).json()) as TokenBody;

      // Survives A's app sign-out (offline_access).
      const out = await authRequest(h.app, 'POST', '/sign-out', undefined, { cookie: flow.cookie });
      expect(out.status).toBe(200);

      vi.setSystemTime(clockAt(2 * HOUR));
      const r1 = await tokenRequest(h.app, refreshGrant(flow.clientId, first.refresh_token ?? ''));
      expect(r1.status).toBe(200);
      const second = (await r1.json()) as TokenBody;
      expect(second.access_token).not.toBe(first.access_token);
      expect(second.refresh_token).toEqual(expect.any(String));
      expect(second.refresh_token).not.toBe(first.refresh_token);
      const { payload } = await jwtVerify(second.access_token, await jwks(h.app), {
        issuer: ISSUER,
        audience: RESOURCE,
      });
      expect(payload.aud).toBe(RESOURCE);

      // Sliding: 29 days idle is fine and renews the refresh token for another 30 days.
      vi.setSystemTime(clockAt(29 * DAY + 2 * HOUR));
      const r2 = await tokenRequest(h.app, refreshGrant(flow.clientId, second.refresh_token ?? ''));
      expect(r2.status).toBe(200);
      const third = (await r2.json()) as TokenBody;

      // 30 idle days + 1 s: invalid_grant.
      vi.setSystemTime(clockAt(59 * DAY + 2 * HOUR + 1000));
      const expired = await tokenRequest(
        h.app,
        refreshGrant(flow.clientId, third.refresh_token ?? ''),
      );
      expect(expired.status).toBe(400);
      expect(((await expired.json()) as { error: string }).error).toBe('invalid_grant');
      expect(await accessTokenRows(t)).toBe(0);
    },
    TIMEOUT,
  );

  it(
    'reusing a rotated refresh token gives invalid_grant and revokes the new one too',
    async () => {
      const { h } = await setup();
      const flow = await authorizeCode(h.app, USER_A);
      const first = (await (await tokenRequest(h.app, codeGrant(flow))).json()) as TokenBody;
      const second = (await (
        await tokenRequest(h.app, refreshGrant(flow.clientId, first.refresh_token ?? ''))
      ).json()) as TokenBody;
      const reuse = await tokenRequest(
        h.app,
        refreshGrant(flow.clientId, first.refresh_token ?? ''),
      );
      expect(reuse.status).toBe(400);
      expect(((await reuse.json()) as { error: string }).error).toBe('invalid_grant');
      const after = await tokenRequest(
        h.app,
        refreshGrant(flow.clientId, second.refresh_token ?? ''),
      );
      expect(after.status).toBe(400);
      expect(((await after.json()) as { error: string }).error).toBe('invalid_grant');
    },
    TIMEOUT,
  );
});

describe('AC10 DCR flow (ADR-003: DCR fallback, loopback redirect)', () => {
  it(
    'registers a loopback client (201) and completes AC7 on another port',
    async () => {
      const { t, h } = await setup();
      const res = await register(h.app, dcrBody());
      expect(res.status).toBe(201);
      const reg = (await res.json()) as {
        client_id: string;
        token_endpoint_auth_method: string;
        client_secret?: string;
      };
      expect(reg.client_id).not.toMatch(/^https:/);
      expect(reg.token_endpoint_auth_method).toBe('none');
      expect(reg).not.toHaveProperty('client_secret');

      const flow = await authorizeCode(h.app, USER_A, { client: 'dcr', clientId: reg.client_id });
      expect(flow.redirectUri).toBe(LOOPBACK_REDIRECT_PORT);
      expect(flow.iss).toBe(ISSUER);
      const tok = await tokenRequest(h.app, codeGrant(flow));
      expect(tok.status).toBe(200);
      const body = (await tok.json()) as TokenBody;
      const { payload } = await jwtVerify(body.access_token, await jwks(h.app), {
        issuer: ISSUER,
        audience: RESOURCE,
      });
      expect(payload.azp).toBe(reg.client_id);
      expect(body).toMatchObject({ token_type: 'Bearer', expires_in: 3600 });
      expect(body.refresh_token).toEqual(expect.any(String));
      const refreshed = await tokenRequest(
        h.app,
        refreshGrant(reg.client_id, body.refresh_token ?? ''),
      );
      expect(refreshed.status).toBe(200);

      // The harness client (both grants, like MCP Inspector) works the same way.
      const both = await registerDcr(h.app);
      const flow2 = await authorizeCode(h.app, USER_A, { client: 'dcr', clientId: both });
      expect((await tokenRequest(h.app, codeGrant(flow2))).status).toBe(200);

      const evil = await register(h.app, {
        ...dcrBody(),
        redirect_uris: ['https://evil.example/cb'],
      });
      expect(evil.status).toBe(400);

      // Public clients only, and no secret or back-channel URI is ever stored.
      expect(await accessTokenRows(t)).toBe(0);
      const rows = await t.query<{
        client_secret: string | null;
        backchannel_logout_uri: string | null;
      }>('select client_secret, backchannel_logout_uri from oauth_client');
      expect(rows.length).toBeGreaterThan(0);
      for (const r of rows)
        expect(r).toEqual({ client_secret: null, backchannel_logout_uri: null });
    },
    TIMEOUT,
  );

  it(
    'anonymous DCR registers only public clients and drops every non-allowlisted field',
    async () => {
      const { t, h } = await setup();
      // No token_endpoint_auth_method: registered as a public client, never with a secret.
      const implicit = await register(h.app, {
        redirect_uris: [LOOPBACK_REDIRECT],
        client_name: 'Sem metodo',
      });
      expect(implicit.status).toBe(201);
      const imp = (await implicit.json()) as Record<string, unknown>;
      expect(imp.token_endpoint_auth_method).toBe('none');
      expect(imp).not.toHaveProperty('client_secret');

      for (const method of ['client_secret_basic', 'client_secret_post']) {
        const res = await register(h.app, { ...dcrBody(), token_endpoint_auth_method: method });
        expect(res.status, method).toBe(400);
        expect(await res.json()).toEqual({ error: 'invalid_client_metadata' });
      }
      const long = await register(h.app, { ...dcrBody(), client_name: 'x'.repeat(101) });
      expect(long.status).toBe(400);

      const dropped: Record<string, unknown> = {
        backchannel_logout_uri: 'https://evil.example/logout',
        post_logout_redirect_uris: ['https://evil.example/out'],
        client_uri: 'javascript:alert(1)',
        logo_uri: 'https://evil.example/logo.png',
        policy_uri: 'data:text/html,x',
        tos_uri: 'https://evil.example/tos',
        contacts: ['x@evil.example'],
        jwks_uri: 'https://evil.example/jwks',
        software_id: 'evil',
        software_version: '1',
        metadata: { a: 1 },
      };
      for (const [key, value] of Object.entries(dropped)) {
        const res = await register(h.app, { ...dcrBody(), [key]: value });
        expect(res.status, key).toBe(201);
        const body = (await res.json()) as Record<string, unknown>;
        expect(body[key], key).toBeUndefined();
        expect(JSON.stringify(body), key).not.toContain('evil');
      }
      const rows = await t.query<Record<string, unknown>>(
        `select client_secret, backchannel_logout_uri, post_logout_redirect_uris, uri, icon,
                policy, tos, contacts, jwks, jwks_uri, software_id, software_version,
                token_endpoint_auth_method
         from oauth_client`,
      );
      expect(rows).toHaveLength(1 + Object.keys(dropped).length);
      for (const r of rows) {
        const { token_endpoint_auth_method: method, ...rest } = r;
        expect(method).toBe('none');
        for (const [k, v] of Object.entries(rest)) expect(v, k).toBeNull();
      }
    },
    TIMEOUT,
  );
});

describe('AC11 paths and origin checks', () => {
  let ctx: Awaited<ReturnType<typeof setup>>;
  let cookie: string;
  beforeAll(async () => {
    ctx = await setup();
    cookie = (await authorizeCode(ctx.h.app, USER_A)).cookie;
  }, TIMEOUT);

  it.each([
    ['GET', '/oauth2/userinfo'],
    ['POST', '/oauth2/userinfo'],
    ['POST', '/oauth2/introspect'],
    ['GET', '/oauth2/end-session'],
    ['POST', '/oauth2/continue'],
    ['POST', '/oauth2/create-client'],
    ['GET', '/oauth2/get-client'],
    ['GET', '/oauth2/get-clients'],
    ['POST', '/oauth2/update-client'],
    ['POST', '/oauth2/delete-client'],
    ['POST', '/oauth2/client/rotate-secret'],
    ['POST', '/oauth2/client/rotate-keys'],
    ['GET', '/oauth2/get-consent'],
    ['GET', '/oauth2/get-consents'],
    ['POST', '/oauth2/update-consent'],
    ['POST', '/oauth2/delete-consent'],
    ['GET', '/oauth2/public-client-prelogin'],
    ['POST', '/admin/oauth2/create-client'],
    ['GET', '/admin/oauth2/resources'],
    ['POST', '/device/code'],
    ['GET', '/token'],
    ['GET', '/.well-known/oauth-authorization-server'],
    ['GET', '/.well-known/openid-configuration'],
    ['GET', '/error'],
  ])('%s %s is 404 even with a session cookie', async (method, path) => {
    const res = await authRequest(ctx.h.app, method, path, method === 'POST' ? {} : undefined, {
      cookie,
    });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'not_found' });
  });

  it('serves the public client view and the JWKS', async () => {
    const pub = await authRequest(
      ctx.h.app,
      'GET',
      `/oauth2/public-client?client_id=${encodeURIComponent(CIMD_CLIENT_ID)}`,
      undefined,
      { cookie },
    );
    expect(pub.status).toBe(200);
    const keys = await ctx.h.app.request(`${ISSUER}/jwks`);
    expect(keys.status).toBe(200);
    expect(((await keys.json()) as { keys: unknown[] }).keys.length).toBeGreaterThan(0);
  });

  it('token, register and revoke work without an Origin; consent rejects a cross-site one', async () => {
    const tokenRes = await tokenRequest(ctx.h.app, { grant_type: 'authorization_code' });
    expect(tokenRes.status).toBe(400);
    expect(((await tokenRes.json()) as { error: string }).error).not.toBe('forbidden_origin');
    expect((await register(ctx.h.app, dcrBody())).status).toBe(201);
    const revoke = await ctx.h.app.request(`${ISSUER}/oauth2/revoke`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-forwarded-for': nextIp() },
      body: new URLSearchParams({ token: 'nao-existe', client_id: CIMD_CLIENT_ID }).toString(),
    });
    expect(revoke.status).not.toBe(403);

    const login = await authorize(ctx.h.app, {
      clientId: CIMD_CLIENT_ID,
      redirectUri: CLAUDE_CALLBACK,
    });
    const crossSite = await consent(
      ctx.h.app,
      cookie,
      signedQuery(login.headers.get('location')),
      true,
      'https://evil.example',
    );
    expect(crossSite.status).toBe(403);
    const noOrigin = await consent(
      ctx.h.app,
      cookie,
      signedQuery(login.headers.get('location')),
      true,
      null,
    );
    expect(noOrigin.status).toBe(403);
  });
});
