/**
 * Spec 013b privacy (CLAUDE.md rule 4): A and B in H1, C in H2, each through their own token. The
 * person comes only from the verified token: forged arguments and headers change nothing, tokens
 * never cross allowlists, and revoking A's grant leaves B working. Synthetic data only.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb, type TestDb } from '../db/test/pglite.ts';
import {
  connectMcp,
  mcpPost,
  seedMcpWorld,
  textOf,
  toolsCall,
  type McpWorld,
} from './test/mcp-client.ts';

let t: TestDb;
let w: McpWorld;

beforeAll(async () => {
  t = await createTestDb();
  w = await seedMcpWorld(t.db);
});
afterAll(async () => {
  await t.close();
});
beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  return () => {
    vi.restoreAllMocks();
  };
});

async function digest(app: McpWorld['h']['app'], token: string): Promise<string> {
  const client = await connectMcp(app, token);
  try {
    const res = await client.callTool({ name: 'context', arguments: {} });
    expect(res.isError).toBeFalsy();
    return JSON.stringify(textOf(res));
  } finally {
    await client.close();
  }
}

describe('013b privacy: each digest is its caller’s', () => {
  it('A and B see themselves as me and only their household; C sees nothing of H1', async () => {
    const a = JSON.parse(await digest(w.h.app, w.tokens.a)) as Record<string, unknown>;
    const b = JSON.parse(await digest(w.h.app, w.tokens.b)) as Record<string, unknown>;
    const c = await digest(w.hc.app, w.tokens.c);
    expect(a.me).toEqual({ name: 'Pessoa A', role: 'owner' });
    expect(a.household).toEqual({ name: 'Casa 1', others: ['Pessoa B'] });
    expect(b.me).toEqual({ name: 'Pessoa B', role: 'partner' });
    expect(b.household).toEqual({ name: 'Casa 1', others: ['Pessoa A'] });
    expect(JSON.parse(c)).toMatchObject({
      me: { name: 'Pessoa C', role: 'owner' },
      household: { name: 'Casa 2', others: [] },
    });
    for (const leak of ['Pessoa A', 'Pessoa B', 'Casa 1', w.ids.h1, w.ids.personA, w.users.a]) {
      expect(c).not.toContain(leak);
    }
    for (const id of Object.values(w.ids)) {
      expect(JSON.stringify([a, b])).not.toContain(id);
    }
  });

  it('forged identity headers and arguments have no effect', async () => {
    const plain = await digest(w.h.app, w.tokens.b);
    const forgedHeaders = {
      'x-person-id': w.ids.personC,
      'x-user-id': w.users.c,
      'x-household-id': w.ids.h2,
      cookie: 'prato.session_token=forged',
    };
    const res = await mcpPost(w.h.app, toolsCall('context'), {
      token: w.tokens.b,
      headers: forgedHeaders,
    });
    const text = await res.text();
    expect(res.status).toBe(200);
    expect(text).toContain('Pessoa B');
    expect(text).not.toContain('Pessoa C');
    expect(plain).toContain('"me":{"name":"Pessoa B"');
    for (const args of [
      { personId: w.ids.personC },
      { householdId: w.ids.h2 },
      { userId: w.users.c },
      { detail: 'brief', personId: w.ids.personA },
    ]) {
      const r = await mcpPost(w.h.app, toolsCall('context', args), { token: w.tokens.b });
      const body = await r.text();
      expect(body).toContain('isError');
      expect(body).not.toMatch(/Pessoa|Casa/);
    }
  });

  it('a token works only under its own allowlist: A on H2’s instance and C on H1’s get 401', async () => {
    expect((await mcpPost(w.hc.app, toolsCall('context'), { token: w.tokens.a })).status).toBe(401);
    expect((await mcpPost(w.h.app, toolsCall('context'), { token: w.tokens.c })).status).toBe(401);
  });

  it('revoking A’s grant blocks A’s unexpired token at once; B keeps working', async () => {
    const before = await digest(w.h.app, w.tokens.b);
    await t.query(`delete from oauth_consent where user_id = '${w.users.a}'`);
    const res = await mcpPost(w.h.app, toolsCall('context'), { token: w.tokens.a });
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate') ?? '').toMatch(/^Bearer error="invalid_token"/);
    expect(await digest(w.h.app, w.tokens.b)).toBe(before);
  });
});
