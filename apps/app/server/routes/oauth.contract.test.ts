/**
 * Spec 013a: `GET /api/oauth/consent-info?<signed query>`, through `app.request()` on PGlite with
 * a stubbed CIMD document (no network). Session required; only verified data is returned.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestDb, type TestDb } from '../db/test/pglite.ts';
import {
  createTestAuthApp,
  ORIGIN,
  sessionCookie,
  type TestApp,
  USER_A,
  USER_B,
} from '../auth/test/harness.ts';
import {
  authorize,
  CIMD_CLIENT_ID,
  LOOPBACK_REDIRECT_PORT,
  pkce,
  registerDcr,
  signedQuery,
  signInWithQuery,
  stubMetadataFetch,
} from '../auth/test/oauth-flow.ts';
import { CLAUDE_CALLBACK } from '../auth/oauth-policy.ts';
import { hasSignedOAuthQuery } from '../../src/auth/continuation.ts';

const TIMEOUT = 60_000;

let t: TestDb;
let app: TestApp;
let cookieA: string;
let cookieB: string;

beforeAll(async () => {
  t = await createTestDb();
  const h = createTestAuthApp(t.db, {}, { fetchClientMetadata: stubMetadataFetch().fetch });
  app = h.app;
  cookieA = sessionCookie(await h.signUp(USER_A)) ?? '';
  cookieB = sessionCookie(await h.signUp(USER_B)) ?? '';
}, TIMEOUT);
afterAll(async () => {
  await t.close();
});

/** Authorize without a session, sign in as A: the signed query of the consent redirect. */
async function consentQuery(clientId: string, redirectUri: string): Promise<string> {
  const login = await authorize(app, { clientId, redirectUri, pkce: pkce() });
  expect(login.status).toBe(302);
  const loginQuery = signedQuery(login.headers.get('location'));
  // The SPA recognises a signed query by `sig` + `ba_param` (`hasSignedOAuthQuery`).
  expect(hasSignedOAuthQuery(loginQuery)).toBe(true);
  const signIn = await signInWithQuery(app, USER_A, loginQuery);
  const body = signIn.body as { redirect?: boolean; url?: string };
  expect(body.redirect).toBe(true);
  const url = body.url ?? '';
  expect(new URL(url, ORIGIN).pathname).toBe('/autorizar');
  expect(hasSignedOAuthQuery(signedQuery(url))).toBe(true);
  return signedQuery(url);
}

function consentInfo(query: string, cookie?: string): Promise<Response> {
  return Promise.resolve(
    app.request(`${ORIGIN}/api/oauth/consent-info?${query}`, {
      headers: cookie ? { cookie } : {},
    }),
  );
}

describe('013a consent-info', () => {
  it(
    'claude.ai CIMD client: known, claude.ai host and redirect, no-store',
    async () => {
      const q = await consentQuery(CIMD_CLIENT_ID, CLAUDE_CALLBACK);
      const res = await consentInfo(q, cookieA);
      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(await res.json()).toEqual({
        client: 'claude',
        redirectHost: 'claude.ai',
        loopback: false,
        scopes: ['prato', 'offline_access'],
      });
    },
    TIMEOUT,
  );

  it(
    'DCR client: unverified, no name or logo, loopback redirect flagged',
    async () => {
      const clientId = await registerDcr(app, { logo_uri: 'https://evil.example/logo.png' });
      const q = await consentQuery(clientId, LOOPBACK_REDIRECT_PORT);
      const res = await consentInfo(q, cookieA);
      expect(res.status).toBe(200);
      const text = await res.text();
      expect(text).not.toContain('evil.example');
      expect(text).not.toContain(clientId);
      expect(text).not.toContain('Inspector');
      expect(JSON.parse(text)).toEqual({
        client: 'unverified',
        redirectHost: '127.0.0.1:51234',
        loopback: true,
        scopes: ['prato', 'offline_access'],
      });
    },
    TIMEOUT,
  );

  it(
    'S2: a DCR client listing claude.ai first and named like Claude is shown as unverified',
    async () => {
      const clientId = await registerDcr(app, {
        redirect_uris: [CLAUDE_CALLBACK, 'http://127.0.0.1/callback'],
        client_name: 'Claude (claude.ai)',
      });
      const q = await consentQuery(clientId, CLAUDE_CALLBACK);
      const res = await consentInfo(q, cookieA);
      expect(res.status).toBe(200);
      const text = await res.text();
      expect(text).not.toContain('Claude');
      expect(JSON.parse(text)).toEqual({
        client: 'unverified',
        redirectHost: 'claude.ai',
        loopback: false,
        scopes: ['prato', 'offline_access'],
      });
    },
    TIMEOUT,
  );

  it(
    'requires a session (401) and carries no user data for any member',
    async () => {
      const q = await consentQuery(CIMD_CLIENT_ID, CLAUDE_CALLBACK);
      const anon = await consentInfo(q);
      expect(anon.status).toBe(401);
      const a = await (await consentInfo(q, cookieA)).text();
      const b = await (await consentInfo(q, cookieB)).text();
      expect(b).toBe(a);
      for (const v of [USER_A.email, USER_A.name, USER_B.email, USER_B.name]) {
        expect(a).not.toContain(v);
      }
    },
    TIMEOUT,
  );

  it(
    'a tampered, unsigned, empty or expired query is 400 OAUTH_REQUEST_INVALID',
    async () => {
      const q = await consentQuery(CIMD_CLIENT_ID, CLAUDE_CALLBACK);
      const tampered = new URLSearchParams(q);
      tampered.set('redirect_uri', 'http://127.0.0.1:9/x');
      const unsigned = new URLSearchParams(q);
      unsigned.delete('sig');
      for (const bad of [tampered.toString(), unsigned.toString(), '', 'error=invalid_client']) {
        const res = await consentInfo(bad, cookieA);
        expect(res.status).toBe(400);
        expect(res.headers.get('cache-control')).toBe('no-store');
        expect(await res.json()).toEqual({ code: 'OAUTH_REQUEST_INVALID' });
      }
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 2 * 60 * 60 * 1000 });
      try {
        const expired = await consentInfo(q, cookieA);
        expect(expired.status).toBe(400);
      } finally {
        vi.useRealTimers();
      }
    },
    TIMEOUT,
  );
});
