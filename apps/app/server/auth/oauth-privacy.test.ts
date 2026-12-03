/**
 * Spec 013 privacy: OAuth grants are per user. B (same household) consents separately, gets a
 * token with `sub` = B, and never touches A's OAuth rows. Nothing secret or identifying reaches
 * the logs across the whole flow. Synthetic users only.
 */
import { inspect } from 'node:util';
import { createLocalJWKSet, type JSONWebKeySet, jwtVerify } from 'jose';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTestDb, type TestDb } from '../db/test/pglite.ts';
import { authOptions } from './auth.ts';
import { CLAUDE_CALLBACK } from './oauth-policy.ts';
import { createTestAuthApp, ORIGIN, TEST_AUTH_CONFIG, USER_A, USER_B } from './test/harness.ts';
import {
  authorize,
  authorizeCode,
  CIMD_CLIENT_ID,
  consent,
  ISSUER,
  register,
  RESOURCE,
  signedQuery,
  signInWithQuery,
  stubMetadataFetch,
  tokenRequest,
} from './test/oauth-flow.ts';

const TIMEOUT = 60_000;
const IP_A = '198.51.100.31';

afterEach(() => {
  vi.restoreAllMocks();
});

async function idOf(t: TestDb, email: string): Promise<string> {
  const [row] = await t.query<{ id: string }>(`select id from auth_user where email = '${email}'`);
  return row?.id ?? '';
}

/** Every OAuth row that belongs to `userId`, serialized. */
async function oauthRowsOf(t: TestDb, userId: string): Promise<string> {
  const rows = await t.query(
    `select 'c' as k, to_jsonb(c) as r from oauth_consent c where user_id = '${userId}'
     union all select 'r', to_jsonb(r) from oauth_refresh_token r where user_id = '${userId}'
     union all select 'a', to_jsonb(a) from oauth_access_token a where user_id = '${userId}'
     order by 1, 2`,
  );
  return JSON.stringify(rows);
}

describe('013 privacy: per-user grants', () => {
  it(
    'B sees the consent step, gets sub = B, and A’s OAuth rows are unchanged',
    async () => {
      const t = await createTestDb();
      const stub = stubMetadataFetch();
      const h = createTestAuthApp(t.db, {}, { fetchClientMetadata: stub.fetch });
      await h.signUp(USER_A);
      await h.signUp(USER_B);
      const [idA, idB] = [await idOf(t, USER_A.email), await idOf(t, USER_B.email)];

      const flowA = await authorizeCode(h.app, USER_A);
      const tokA = await tokenRequest(h.app, {
        grant_type: 'authorization_code',
        code: flowA.code,
        code_verifier: flowA.verifier,
        redirect_uri: flowA.redirectUri,
        client_id: flowA.clientId,
        resource: RESOURCE,
      });
      expect(tokA.status).toBe(200);
      const before = await oauthRowsOf(t, idA);
      expect(before).toContain(idA);

      // B, on the same CIMD client, is sent to the consent page (consent is per user).
      const login = await authorize(h.app, {
        clientId: CIMD_CLIENT_ID,
        redirectUri: CLAUDE_CALLBACK,
      });
      const signIn = await signInWithQuery(
        h.app,
        USER_B,
        signedQuery(login.headers.get('location')),
      );
      const next = new URL((signIn.body as { url: string }).url, ORIGIN);
      expect(next.pathname).toBe('/autorizar');
      expect(next.searchParams.get('code')).toBeNull();

      const flowB = await authorizeCode(h.app, USER_B);
      const tokB = (await (
        await tokenRequest(h.app, {
          grant_type: 'authorization_code',
          code: flowB.code,
          code_verifier: flowB.verifier,
          redirect_uri: flowB.redirectUri,
          client_id: flowB.clientId,
          resource: RESOURCE,
        })
      ).json()) as { access_token: string };
      const keys = createLocalJWKSet(
        (await (await h.app.request(`${ISSUER}/jwks`)).json()) as JSONWebKeySet,
      );
      const { payload } = await jwtVerify(tokB.access_token, keys, {
        issuer: ISSUER,
        audience: RESOURCE,
      });
      expect(payload.sub).toBe(idB);
      expect(payload.sub).not.toBe(idA);
      expect(JSON.stringify(payload)).not.toContain(USER_B.email);

      // A's consent and refresh rows are byte-for-byte unchanged; B has their own.
      expect(await oauthRowsOf(t, idA)).toBe(before);
      expect(await oauthRowsOf(t, idB)).toContain(idB);

      // B's consent cookie cannot approve a request on A's behalf: the code is B's.
      const loginA = await authorize(h.app, {
        clientId: CIMD_CLIENT_ID,
        redirectUri: CLAUDE_CALLBACK,
      });
      const res = await consent(h.app, flowB.cookie, signedQuery(loginA.headers.get('location')));
      expect(res.status).toBe(200);
      expect(await oauthRowsOf(t, idA)).toBe(before);
    },
    TIMEOUT,
  );
});

describe('013 privacy: logs', () => {
  it('Better Auth logs at error level only', () => {
    const o = authOptions(null as never, TEST_AUTH_CONFIG, () => Promise.resolve(null));
    expect(o.logger.level).toBe('error');
  });

  it(
    'AC7–AC10 log no code, verifier, token, cookie, oauth_query, email or IP',
    async () => {
      const t = await createTestDb();
      const stub = stubMetadataFetch();
      const h = createTestAuthApp(t.db, {}, { fetchClientMetadata: stub.fetch });
      await h.signUp(USER_A, { ip: IP_A });
      const spies = (['error', 'warn', 'log', 'info', 'debug'] as const).map((m) =>
        vi.spyOn(console, m).mockImplementation(() => undefined),
      );
      const secrets: string[] = [USER_A.email, USER_A.password, IP_A];

      for (const client of ['cimd', 'dcr'] as const) {
        const flow = await authorizeCode(h.app, USER_A, { client });
        const tok = (await (
          await tokenRequest(
            h.app,
            {
              grant_type: 'authorization_code',
              code: flow.code,
              code_verifier: flow.verifier,
              redirect_uri: flow.redirectUri,
              client_id: flow.clientId,
              resource: RESOURCE,
            },
            IP_A,
          )
        ).json()) as { access_token: string; refresh_token: string };
        const refreshed = (await (
          await tokenRequest(
            h.app,
            {
              grant_type: 'refresh_token',
              refresh_token: tok.refresh_token,
              client_id: flow.clientId,
              resource: RESOURCE,
            },
            IP_A,
          )
        ).json()) as { access_token: string; refresh_token: string };
        // Failures log nothing either: reuse, a wrong verifier, a tampered query.
        await tokenRequest(h.app, {
          grant_type: 'refresh_token',
          refresh_token: tok.refresh_token,
          client_id: flow.clientId,
        });
        await tokenRequest(h.app, {
          grant_type: 'authorization_code',
          code: flow.code,
          code_verifier: flow.verifier,
          redirect_uri: flow.redirectUri,
          client_id: flow.clientId,
        });
        const login = await authorize(h.app, {
          clientId: flow.clientId,
          redirectUri: flow.redirectUri,
        });
        const query = signedQuery(login.headers.get('location'));
        await consent(h.app, flow.cookie, `${query}x`);
        secrets.push(
          flow.code,
          flow.verifier,
          flow.cookie,
          decodeURIComponent(flow.cookie.split('=')[1] ?? ''),
          tok.access_token,
          tok.refresh_token,
          refreshed.access_token,
          refreshed.refresh_token,
          query,
          new URLSearchParams(query).get('sig') ?? '',
        );
      }
      await register(h.app, { redirect_uris: ['https://evil.example/cb'] }, IP_A);

      const out = spies.map((s) => inspect(s.mock.calls, { depth: 10 })).join('\n');
      for (const s of secrets.filter((x) => x.length >= 8)) {
        expect(out).not.toContain(s);
      }
    },
    TIMEOUT,
  );
});
