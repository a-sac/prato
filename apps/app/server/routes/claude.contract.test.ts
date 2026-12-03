/**
 * Spec 013c: `GET /api/me/claude`, `DELETE /api/me/claude/:id` and `DELETE /api/me/claude`.
 * Session-only, origin-guarded, `no-store`; revocation blocks the next `/mcp` call and the next
 * refresh, a reconnect never revives old tokens, and A never sees or touches B's rows.
 * Synthetic users and clients only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { USER_A, USER_B } from '../auth/test/harness.ts';
import {
  authorizeCode,
  type FlowResult,
  issueTestToken,
  RESOURCE,
  stubMetadataFetch,
  tokenRequest,
  type TestToken,
} from '../auth/test/oauth-flow.ts';
import { createTestDb, type TestDb } from '../db/test/pglite.ts';
import { api, seedLinkedHouseholds, type Household } from '../http/test/api.ts';
import { mcpPost, toolsCall } from '../mcp/test/mcp-client.ts';

const TIMEOUT = 120_000;
const NOT_FOUND = '{"code":"NOT_FOUND"}';
const UNKNOWN = '00000000-0000-4000-8000-000000000000';

interface Connection {
  id: string;
  client: string;
  clientHost: string;
  clientName: string | null;
  since: string;
}

let t: TestDb;
let hh: Household;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-03-01T10:00:00Z') });
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  t = await createTestDb();
  hh = await seedLinkedHouseholds(t.db, {
    app: { fetchClientMetadata: stubMetadataFetch().fetch },
  });
}, TIMEOUT);
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await t.close();
});

function advance(seconds: number): void {
  vi.setSystemTime(new Date(Date.now() + seconds * 1000));
}

async function list(cookie: string): Promise<Connection[]> {
  const res = await api(hh.h.app, 'GET', '/api/me/claude', { cookie });
  expect(res.status).toBe(200);
  return ((await res.json()) as { connections: Connection[] }).connections;
}

async function mcpStatus(token: string): Promise<number> {
  return (await mcpPost(hh.h.app, toolsCall('context'), { token })).status;
}

function refresh(tok: TestToken): Promise<Response> {
  return tokenRequest(hh.h.app, {
    grant_type: 'refresh_token',
    refresh_token: tok.refreshToken,
    client_id: tok.clientId,
    resource: RESOURCE,
  });
}

function exchange(flow: FlowResult): Promise<Response> {
  return tokenRequest(hh.h.app, {
    grant_type: 'authorization_code',
    code: flow.code,
    code_verifier: flow.verifier,
    redirect_uri: flow.redirectUri,
    client_id: flow.clientId,
    resource: RESOURCE,
  });
}

async function expectInvalidGrant(res: Response): Promise<void> {
  expect(res.status).toBe(400);
  expect(((await res.json()) as { error: string }).error).toBe('invalid_grant');
}

async function rowsOf(userId: string): Promise<string> {
  const rows = await t.query(
    `select 'c' as k, to_jsonb(c) as r from oauth_consent c where user_id = '${userId}'
     union all select 'r', to_jsonb(r) from oauth_refresh_token r where user_id = '${userId}'
     union all select 'a', to_jsonb(a) from oauth_access_token a where user_id = '${userId}'
     order by 1, 2`,
  );
  return JSON.stringify(rows);
}

describe('013c GET /api/me/claude', () => {
  it(
    'lists only the caller’s connections, no-store, with no ids beyond the connection id',
    async () => {
      expect(await list(hh.cookies.a)).toEqual([]);
      const tokA = await issueTestToken(hh.h.app, USER_A);
      await issueTestToken(hh.h.app, USER_B);
      const res = await api(hh.h.app, 'GET', '/api/me/claude', { cookie: hh.cookies.a });
      expect(res.headers.get('cache-control')).toBe('no-store');
      const body = (await res.json()) as { connections: Connection[] };
      expect(Object.keys(body)).toEqual(['connections']);
      expect(body.connections).toEqual([
        {
          id: expect.stringMatching(/^[0-9a-f-]{36}$/) as unknown,
          client: 'claude',
          clientHost: 'claude.ai',
          clientName: 'Cliente de teste',
          since: '2026-03-01T10:00:00.000Z',
        },
      ]);
      const text = JSON.stringify(body);
      for (const leak of [hh.users.a, hh.users.b, tokA.clientId, tokA.refreshToken]) {
        expect(text).not.toContain(leak);
      }
      const listB = await list(hh.cookies.b);
      expect(listB).toHaveLength(1);
      expect(listB[0]?.id).not.toBe(body.connections[0]?.id);
    },
    TIMEOUT,
  );

  it('needs a session', async () => {
    for (const [method, path] of [
      ['GET', '/api/me/claude'],
      ['DELETE', '/api/me/claude'],
      ['DELETE', `/api/me/claude/${UNKNOWN}`],
    ] as const) {
      const res = await api(hh.h.app, method, path);
      expect(res.status).toBe(401);
    }
  });

  it(
    'DELETE refuses a foreign Origin with 403 and revokes nothing',
    async () => {
      await issueTestToken(hh.h.app, USER_A);
      const before = await rowsOf(hh.users.a);
      const [conn] = await list(hh.cookies.a);
      for (const path of ['/api/me/claude', `/api/me/claude/${conn?.id ?? ''}`]) {
        const res = await api(hh.h.app, 'DELETE', path, {
          cookie: hh.cookies.a,
          origin: 'https://evil.example',
        });
        expect(res.status).toBe(403);
      }
      expect(await rowsOf(hh.users.a)).toBe(before);
    },
    TIMEOUT,
  );
});

describe('013c DELETE /api/me/claude/:id', () => {
  it(
    'revokes at once: /mcp 401, refresh invalid_grant; 204 then 404; B keeps working',
    async () => {
      const tokA = await issueTestToken(hh.h.app, USER_A);
      const tokB = await issueTestToken(hh.h.app, USER_B);
      expect(await mcpStatus(tokA.accessToken)).toBe(200);
      const beforeB = await rowsOf(hh.users.b);
      const [conn] = await list(hh.cookies.a);
      advance(5);

      const del = await api(hh.h.app, 'DELETE', `/api/me/claude/${conn?.id ?? ''}`, {
        cookie: hh.cookies.a,
      });
      expect(del.status).toBe(204);
      expect(del.headers.get('cache-control')).toBe('no-store');
      expect(await del.text()).toBe('');

      expect(await mcpStatus(tokA.accessToken)).toBe(401);
      const r = await refresh(tokA);
      expect(r.status).toBe(400);
      expect(((await r.json()) as { error: string }).error).toBe('invalid_grant');
      expect(await list(hh.cookies.a)).toEqual([]);

      const again = await api(hh.h.app, 'DELETE', `/api/me/claude/${conn?.id ?? ''}`, {
        cookie: hh.cookies.a,
      });
      expect(again.status).toBe(404);
      expect(await again.text()).toBe(NOT_FOUND);

      expect(await rowsOf(hh.users.b)).toBe(beforeB);
      expect(await mcpStatus(tokB.accessToken)).toBe(200);
    },
    TIMEOUT,
  );

  it(
    'another user’s id, an unknown id and a malformed id give the same 404 and touch nothing',
    async () => {
      await issueTestToken(hh.h.app, USER_A);
      const tokB = await issueTestToken(hh.h.app, USER_B);
      const [connB] = await list(hh.cookies.b);
      const before = [await rowsOf(hh.users.a), await rowsOf(hh.users.b)];
      for (const id of [connB?.id ?? '', UNKNOWN, 'not-a-uuid']) {
        const res = await api(hh.h.app, 'DELETE', `/api/me/claude/${id}`, {
          cookie: hh.cookies.a,
        });
        expect(res.status).toBe(404);
        expect(res.headers.get('cache-control')).toBe('no-store');
        expect(await res.text()).toBe(NOT_FOUND);
      }
      expect([await rowsOf(hh.users.a), await rowsOf(hh.users.b)]).toEqual(before);
      expect(await mcpStatus(tokB.accessToken)).toBe(200);
    },
    TIMEOUT,
  );

  it(
    'a reconnect creates a new consent; the old JWT stays rejected, the new one works',
    async () => {
      const old = await issueTestToken(hh.h.app, USER_A);
      advance(5);
      const [conn] = await list(hh.cookies.a);
      const del = await api(hh.h.app, 'DELETE', `/api/me/claude/${conn?.id ?? ''}`, {
        cookie: hh.cookies.a,
      });
      expect(del.status).toBe(204);
      advance(5);

      const fresh = await issueTestToken(hh.h.app, USER_A);
      const [again] = await list(hh.cookies.a);
      expect(again?.id).not.toBe(conn?.id);
      expect(again?.since).toBe('2026-03-01T10:00:10.000Z');
      expect(await mcpStatus(fresh.accessToken)).toBe(200);
      expect(await mcpStatus(old.accessToken)).toBe(401);
      // The old refresh token is unknown (deleted), not reused: no family teardown.
      await expectInvalidGrant(await refresh(old));
      expect((await refresh(fresh)).status).toBe(200);
      expect(await mcpStatus(fresh.accessToken)).toBe(200);
    },
    TIMEOUT,
  );
});

describe('013c no consent, no live token', () => {
  it(
    'a code issued before the revoke cannot be exchanged, and a reconnect revives nothing',
    async () => {
      const flowA = await authorizeCode(hh.h.app, USER_A);
      const flowB = await authorizeCode(hh.h.app, USER_B);
      advance(5);
      const del = await api(hh.h.app, 'DELETE', '/api/me/claude', { cookie: hh.cookies.a });
      expect(del.status).toBe(204);
      await expectInvalidGrant(await exchange(flowA));
      advance(5);

      const fresh = await issueTestToken(hh.h.app, USER_A);
      expect(await mcpStatus(fresh.accessToken)).toBe(200);
      await expectInvalidGrant(await exchange(flowA));
      // B's pending code is not A's to delete.
      expect((await exchange(flowB)).status).toBe(200);
    },
    TIMEOUT,
  );

  it(
    'a token that outlived a revoke (an in-flight rotation) is revoked by the reconnect',
    async () => {
      const survivor = await issueTestToken(hh.h.app, USER_A);
      const tokB = await issueTestToken(hh.h.app, USER_B);
      advance(5);
      // The race's end state: the consent is gone but a refresh token inserted after the revoke's
      // UPDATE is still live.
      await t.query(`delete from oauth_consent where user_id = '${hh.users.a}'`);
      expect(await mcpStatus(survivor.accessToken)).toBe(401);
      advance(5);

      const fresh = await issueTestToken(hh.h.app, USER_A);
      expect(await mcpStatus(fresh.accessToken)).toBe(200);
      const rotated = await refresh(fresh);
      expect(rotated.status).toBe(200);
      const next = (await rotated.json()) as { refresh_token: string };
      expect((await refresh(tokB)).status).toBe(200);
      // The survivor was deleted by the reconnect: unknown, so no reuse teardown of `fresh`.
      await expectInvalidGrant(await refresh(survivor));
      expect(await mcpStatus(survivor.accessToken)).toBe(401);
      expect((await refresh({ ...fresh, refreshToken: next.refresh_token })).status).toBe(200);
    },
    TIMEOUT,
  );
});

describe('013c an orphan refresh token never rotates', () => {
  async function expectRejected(res: Response): Promise<void> {
    expect(res.status).toBe(400);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.error).toBe('invalid_grant');
    expect(body).not.toHaveProperty('access_token');
    expect(body).not.toHaveProperty('refresh_token');
  }

  it(
    'a refresh token that outlived the revoke is rejected and deleted; B is untouched',
    async () => {
      const survivor = await issueTestToken(hh.h.app, USER_A);
      const tokB = await issueTestToken(hh.h.app, USER_B);
      advance(5);
      // The race's end state: the consent is gone but a refresh token is still live.
      await t.query(`delete from oauth_consent where user_id = '${hh.users.a}'`);
      const beforeB = await rowsOf(hh.users.b);

      await expectRejected(await refresh(survivor));
      expect(
        await t.query(`select 1 from oauth_refresh_token where user_id = '${hh.users.a}'`),
      ).toEqual([]);
      await expectInvalidGrant(await refresh(survivor));
      expect(await rowsOf(hh.users.b)).toBe(beforeB);
      expect((await refresh(tokB)).status).toBe(200);
      expect(await mcpStatus(tokB.accessToken)).toBe(200);
    },
    TIMEOUT,
  );

  it(
    'a reconnect in the same second does not let the orphan rotate; the new tokens work',
    async () => {
      const survivor = await issueTestToken(hh.h.app, USER_A);
      advance(5);
      await t.query(`delete from oauth_consent where user_id = '${hh.users.a}'`);
      advance(5);

      // Before the fix, this rotation got a fresh `created_at` in the reconnect's second, so the
      // reconnect's orphan sweep (strictly older) kept it and its JWT reached /mcp.
      await expectRejected(await refresh(survivor));
      const fresh = await issueTestToken(hh.h.app, USER_A);
      await expectRejected(await refresh(survivor));

      expect(await mcpStatus(fresh.accessToken)).toBe(200);
      const rotated = await refresh(fresh);
      expect(rotated.status).toBe(200);
      const next = (await rotated.json()) as { access_token: string; refresh_token: string };
      expect(await mcpStatus(next.access_token)).toBe(200);
      expect((await refresh({ ...fresh, refreshToken: next.refresh_token })).status).toBe(200);
    },
    TIMEOUT,
  );
});

describe('013c a pending code with a NUL in state', () => {
  it(
    'never blocks a revoke: B’s poisoned code leaves A’s revoke-one and revoke-all working',
    async () => {
      const NUL_STATE = 'x\u0000y';
      const cimd = await issueTestToken(hh.h.app, USER_A);
      const dcr = await issueTestToken(hh.h.app, USER_A, { client: 'dcr' });
      const flowB = await authorizeCode(hh.h.app, USER_B, { state: NUL_STATE });
      const flowA = await authorizeCode(hh.h.app, USER_A, { state: NUL_STATE });
      expect(flowB.state).toBe(NUL_STATE);
      const conn = (await list(hh.cookies.a)).find((c) => c.client === 'claude');
      advance(5);

      const one = await api(hh.h.app, 'DELETE', `/api/me/claude/${conn?.id ?? ''}`, {
        cookie: hh.cookies.a,
      });
      expect(one.status).toBe(204);
      expect(await mcpStatus(cimd.accessToken)).toBe(401);
      await expectInvalidGrant(await refresh(cimd));
      // A's own NUL-state code is deleted with the connection.
      await expectInvalidGrant(await exchange(flowA));
      expect(await mcpStatus(dcr.accessToken)).toBe(200);

      const all = await api(hh.h.app, 'DELETE', '/api/me/claude', { cookie: hh.cookies.a });
      expect(all.status).toBe(204);
      expect(await mcpStatus(dcr.accessToken)).toBe(401);
      await expectInvalidGrant(await refresh(dcr));
      expect(await list(hh.cookies.a)).toEqual([]);
      // B's pending code is not A's to delete.
      expect((await exchange(flowB)).status).toBe(200);
    },
    TIMEOUT,
  );
});

describe('013c DELETE /api/me/claude (all)', () => {
  it(
    'revokes every connection of the caller, is idempotent, and leaves B untouched',
    async () => {
      const cimd = await issueTestToken(hh.h.app, USER_A);
      const dcr = await issueTestToken(hh.h.app, USER_A, { client: 'dcr' });
      const tokB = await issueTestToken(hh.h.app, USER_B);
      expect(await list(hh.cookies.a)).toHaveLength(2);
      const beforeB = await rowsOf(hh.users.b);
      advance(5);

      for (let i = 0; i < 2; i++) {
        const res = await api(hh.h.app, 'DELETE', '/api/me/claude', { cookie: hh.cookies.a });
        expect(res.status).toBe(204);
        expect(res.headers.get('cache-control')).toBe('no-store');
      }
      expect(await list(hh.cookies.a)).toEqual([]);
      for (const tok of [cimd, dcr]) {
        expect(await mcpStatus(tok.accessToken)).toBe(401);
        expect((await refresh(tok)).status).toBe(400);
      }
      expect(await rowsOf(hh.users.b)).toBe(beforeB);
      expect(await mcpStatus(tokB.accessToken)).toBe(200);
      expect(await list(hh.cookies.b)).toHaveLength(1);
    },
    TIMEOUT,
  );
});
