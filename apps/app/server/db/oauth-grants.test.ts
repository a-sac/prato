/**
 * Spec 013c data layer: `grantsFor(db)(userId)` lists and revokes only that user's Claude
 * connections. Synthetic users and clients only.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CLAUDE_CALLBACK,
  CLAUDE_CIMD_CLIENT_ID,
  CLAUDE_CODE_CIMD_CLIENT_ID,
} from '../auth/oauth-policy.ts';
import { createTestAuthApp, USER_A, USER_B } from '../auth/test/harness.ts';
import { issueTestToken, stubMetadataFetch, type TestToken } from '../auth/test/oauth-flow.ts';
import { userIdOf } from '../http/test/api.ts';
import { clientHost, connectionClient, grantsFor } from './oauth-grants.ts';
import { createTestDb, type TestDb } from './test/pglite.ts';

const TIMEOUT = 120_000;

let t: TestDb;
let h: ReturnType<typeof createTestAuthApp>;
let a: string;
let b: string;

beforeAll(async () => {
  t = await createTestDb();
  h = createTestAuthApp(t.db, {}, { fetchClientMetadata: stubMetadataFetch().fetch });
  await h.signUp(USER_A);
  await h.signUp(USER_B);
  a = await userIdOf(t.db, USER_A.email);
  b = await userIdOf(t.db, USER_B.email);
}, TIMEOUT);
afterAll(async () => {
  await t.close();
});

const grants = (userId: string) => grantsFor(t.db)(userId);

async function rowsOf(userId: string): Promise<string> {
  const rows = await t.query(
    `select 'c' as k, to_jsonb(c) as r from oauth_consent c where user_id = '${userId}'
     union all select 'r', to_jsonb(r) from oauth_refresh_token r where user_id = '${userId}'
     union all select 'a', to_jsonb(a) from oauth_access_token a where user_id = '${userId}'
     order by 1, 2`,
  );
  return JSON.stringify(rows);
}

async function liveRefresh(userId: string, clientId: string): Promise<number> {
  const rows = await t.query<{ n: number }>(
    `select count(*)::int as n from oauth_refresh_token
     where user_id = '${userId}' and client_id = '${clientId}' and revoked is null`,
  );
  return rows[0]?.n ?? -1;
}

describe('connectionClient', () => {
  it('labels only the pinned Claude CIMD ids; a DCR client named Claude with claude.ai’s callback is unverified', () => {
    expect(connectionClient(CLAUDE_CIMD_CLIENT_ID)).toBe('claude');
    expect(connectionClient(CLAUDE_CODE_CIMD_CLIENT_ID)).toBe('claudeLocal');
    for (const id of [
      'abc123',
      'https://claude.ai/oauth/other',
      `${CLAUDE_CIMD_CLIENT_ID}/`,
      'https://claude.ai.evil.example/oauth/mcp-oauth-client-metadata',
    ]) {
      expect(connectionClient(id)).toBe('unverified');
    }
    expect(clientHost('dcr-id', [CLAUDE_CALLBACK])).toBe('claude.ai');
    expect(clientHost('dcr-id', [])).toBeNull();
    expect(clientHost('dcr-id', ['not a url'])).toBeNull();
    expect(clientHost(CLAUDE_CIMD_CLIENT_ID, ['http://127.0.0.1/cb'])).toBe('claude.ai');
  });
});

describe('013c grants', () => {
  let cimdA: TestToken;
  let dcrA: TestToken;

  beforeAll(async () => {
    cimdA = await issueTestToken(h.app, USER_A);
    dcrA = await issueTestToken(h.app, USER_A, { client: 'dcr' });
    await issueTestToken(h.app, USER_B);
  }, TIMEOUT);

  it('lists each of the user’s connections with host, name and since; never another user’s', async () => {
    const list = await grants(a).list();
    expect(list).toHaveLength(2);
    const cimd = list.find((c) => c.clientHost === 'claude.ai');
    const dcr = list.find((c) => c.clientHost === '127.0.0.1');
    expect(cimd).toMatchObject({ client: 'claude', clientName: 'Cliente de teste' });
    expect(dcr).toMatchObject({ client: 'unverified', clientName: 'Inspector de teste' });
    for (const c of list) {
      expect(Object.keys(c).sort()).toEqual(['client', 'clientHost', 'clientName', 'id', 'since']);
      expect(c.id).toMatch(/^[0-9a-f-]{36}$/);
      expect(Number.isNaN(Date.parse(c.since))).toBe(false);
    }
    const listB = await grants(b).list();
    expect(listB).toHaveLength(1);
    expect(listB[0]?.clientHost).toBe('claude.ai');
    expect(listB[0]?.id).not.toBe(cimd?.id);
  });

  it('an unknown, malformed or other user’s id revokes nothing', async () => {
    const before = [await rowsOf(a), await rowsOf(b)];
    const [idB] = (await grants(b).list()).map((c) => c.id);
    expect(await grants(a).revoke(idB)).toBe(false);
    expect(await grants(a).revoke('00000000-0000-4000-8000-000000000000')).toBe(false);
    expect(await grants(a).revoke('not-a-uuid')).toBe(false);
    expect([await rowsOf(a), await rowsOf(b)]).toEqual(before);
  });

  it('revoke(id) deletes that consent and its tokens only; B is untouched', async () => {
    const beforeB = await rowsOf(b);
    const cimd = (await grants(a).list()).find((c) => c.clientHost === 'claude.ai');
    expect(await liveRefresh(a, CLAUDE_CIMD_CLIENT_ID)).toBe(1);
    expect(await grants(a).revoke(cimd?.id)).toBe(true);
    expect(await liveRefresh(a, cimdA.clientId)).toBe(0);
    expect(await liveRefresh(a, dcrA.clientId)).toBe(1);
    // Deleted, not flagged: a replayed revoked token must not trigger Better Auth's reuse teardown.
    for (const table of ['oauth_refresh_token', 'oauth_access_token']) {
      const rows = await t.query(
        `select id from ${table} where user_id = '${a}' and client_id = '${cimdA.clientId}'`,
      );
      expect(rows).toEqual([]);
    }
    expect((await grants(a).list()).map((c) => c.clientHost)).toEqual(['127.0.0.1']);
    expect(await grants(a).revoke(cimd?.id)).toBe(false);
    expect(await rowsOf(b)).toBe(beforeB);
  });

  it('revoke() removes all of the user’s connections and is idempotent; B is untouched', async () => {
    const beforeB = await rowsOf(b);
    expect(await grants(a).revoke()).toBe(true);
    expect(await grants(a).list()).toEqual([]);
    expect(await liveRefresh(a, dcrA.clientId)).toBe(0);
    expect(await grants(a).revoke()).toBe(true);
    expect(await rowsOf(b)).toBe(beforeB);
    expect(await grants(b).list()).toHaveLength(1);
  });
});
