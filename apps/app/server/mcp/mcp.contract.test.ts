/**
 * Spec 013b contract: `POST /mcp` behind the bearer gate, the `context` tool on both protocol eras,
 * the per-user limit and content-free logging. PGlite, `app.request()`, tokens from the scripted
 * OAuth flow. Synthetic data only.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.ts';
import { createTestAuthApp, ORIGIN, TEST_AUTH_CONFIG, USER_A } from '../auth/test/harness.ts';
import { ISSUER, RESOURCE } from '../auth/test/oauth-flow.ts';
import { MCP_RATE_LIMIT } from '../db/mcp-principal.ts';
import { createTestDb, type TestDb } from '../db/test/pglite.ts';
import { MAX_MCP_BODY_BYTES } from './routes.ts';
import {
  connectMcp,
  INITIALIZE,
  MCP_URL,
  MODERN,
  mcpPost,
  seedMcpWorld,
  textOf,
  toolsCall,
  TOOLS_LIST,
  type McpWorld,
} from './test/mcp-client.ts';

const CHALLENGE_METADATA = `resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/mcp"`;

let t: TestDb;
let w: McpWorld;

beforeAll(async () => {
  t = await createTestDb();
  w = await seedMcpWorld(t.db);
});
afterAll(async () => {
  await t.close();
});
afterEach(() => {
  vi.restoreAllMocks();
});

function quiet() {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
}

/** A JWT signed with the server's own key: everything valid except what `payload` overrides. */
async function signed(payload: Record<string, unknown>): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const auth = w.h.auth();
  const res = await auth.api.signJWT({
    body: {
      payload: {
        iss: ISSUER,
        aud: RESOURCE,
        sub: w.users.a,
        azp: w.clientIds.a,
        scope: 'prato offline_access',
        iat: now,
        exp: now + 600,
        ...payload,
      },
    },
  });
  return res.token;
}

async function expectRpcError(res: Response, status: number) {
  expect(res.status).toBe(status);
  expect(res.headers.get('content-type')).toContain('application/json');
  expect(res.headers.get('cache-control')).toBe('no-store');
  expect([...res.headers.keys()].filter((k) => k.startsWith('access-control-'))).toEqual([]);
  const body = (await res.json()) as { jsonrpc: string; id: unknown; error: { code: number } };
  expect(body.jsonrpc).toBe('2.0');
  expect(body.id).toBeNull();
  expect(typeof body.error.code).toBe('number');
  return body;
}

describe('013b gate: 401/403 with WWW-Authenticate (ADR-003 checklist)', () => {
  it('no token: 401, resource metadata and scope in the challenge, JSON-RPC body', async () => {
    quiet();
    const res = await mcpPost(w.h.app, INITIALIZE);
    expect(res.headers.get('www-authenticate')).toBe(`Bearer ${CHALLENGE_METADATA}, scope="prato"`);
    await expectRpcError(res, 401);
  });

  it('a malformed token: 401 invalid_token', async () => {
    quiet();
    const res = await mcpPost(w.h.app, INITIALIZE, { token: 'not.a.jwt' });
    const header = res.headers.get('www-authenticate') ?? '';
    expect(header).toMatch(/^Bearer error="invalid_token"/);
    expect(header).toContain(CHALLENGE_METADATA);
    expect(header).toContain('scope="prato"');
    await expectRpcError(res, 401);
  });

  it.each([
    ['typ is not at+jwt (a JWT the server signed, valid otherwise)', {}],
    ['another audience', { aud: `${ORIGIN}/other` }],
    ['another issuer', { iss: `${ORIGIN}/api/other` }],
    ['expired', { exp: Math.floor(Date.now() / 1000) - 60, iat: 1 }],
    ['no azp', { azp: undefined }],
    ['a sub that is not a user', { sub: '00000000-0000-4000-8000-000000000000' }],
  ])('rejects a token with %s: 401 invalid_token', async (_label, payload) => {
    quiet();
    const res = await mcpPost(w.h.app, INITIALIZE, { token: await signed(payload) });
    expect(res.headers.get('www-authenticate') ?? '').toMatch(/^Bearer error="invalid_token"/);
    await expectRpcError(res, 401);
  });

  it('a token without the prato scope: 403 insufficient_scope', async () => {
    quiet();
    const res = await mcpPost(w.h.app, INITIALIZE, {
      token: await signed({ scope: 'offline_access' }),
    });
    const header = res.headers.get('www-authenticate') ?? '';
    expect(header).toContain('error="insufficient_scope"');
    expect(header).toContain('scope="prato"');
    await expectRpcError(res, 403);
  });

  it('an untrusted Origin: 403 before the token is looked at; a trusted one passes', async () => {
    quiet();
    const evil = await mcpPost(w.h.app, INITIALIZE, {
      token: w.tokens.a,
      headers: { origin: 'https://evil.example' },
    });
    await expectRpcError(evil, 403);
    const ok = await mcpPost(w.h.app, INITIALIZE, {
      token: w.tokens.a,
      headers: { origin: ORIGIN },
    });
    expect(ok.status).toBe(200);
  });

  it('GET and DELETE: 405 (stateless, no stream or session)', async () => {
    for (const method of ['GET', 'DELETE']) {
      const res = await w.h.app.request(MCP_URL, {
        method,
        headers: { authorization: `Bearer ${w.tokens.a}` },
      });
      expect(res.headers.get('allow')).toBe('POST');
      await expectRpcError(res, 405);
    }
  });

  it('a body over 256 KB: 413 before it is read', async () => {
    quiet();
    const res = await mcpPost(w.h.app, null, {
      token: w.tokens.a,
      raw: `{"x":"${'a'.repeat(MAX_MCP_BODY_BYTES)}"}`,
    });
    expect(res.status).toBe(413);
  });

  it('auth or database unconfigured: 503', async () => {
    quiet();
    const res = await mcpPost(createApp({ commit: 't', db: null, auth: null }), INITIALIZE, {
      token: w.tokens.a,
    });
    await expectRpcError(res, 503);
  });

  it('a user removed from the allowlist: 401 on their next call', async () => {
    quiet();
    const onlyB = createTestAuthApp(t.db, {
      allowedEmails: [TEST_AUTH_CONFIG.allowedEmails[1] ?? ''],
    });
    const res = await mcpPost(onlyB.app, INITIALIZE, { token: w.tokens.a });
    expect(res.headers.get('www-authenticate') ?? '').toMatch(/^Bearer error="invalid_token"/);
    await expectRpcError(res, 401);
    expect((await mcpPost(onlyB.app, INITIALIZE, { token: w.tokens.b })).status).toBe(200);
  });

  it('a token older than the consent (a reconnect after revocation): 401', async () => {
    quiet();
    await t.query(
      `update oauth_consent set created_at = now() + interval '1 hour' where user_id = '${w.users.a}'`,
    );
    try {
      const res = await mcpPost(w.h.app, INITIALIZE, { token: w.tokens.a });
      await expectRpcError(res, 401);
    } finally {
      await t.query(
        `update oauth_consent set created_at = now() - interval '1 hour' where user_id = '${w.users.a}'`,
      );
    }
    expect((await mcpPost(w.h.app, INITIALIZE, { token: w.tokens.a })).status).toBe(200);
  });
});

describe('013b per-user rate limit', () => {
  it(`${String(MCP_RATE_LIMIT.max)} calls per minute per user, then 429 with Retry-After; the window resets`, async () => {
    quiet();
    let now = Date.UTC(2031, 0, 1, 12, 0, 0);
    const h = createTestAuthApp(t.db, {}, { clock: () => new Date(now) });
    for (let i = 0; i < MCP_RATE_LIMIT.max; i++) {
      expect((await mcpPost(h.app, TOOLS_LIST, { token: w.tokens.b })).status).toBe(200);
    }
    now += 20_000;
    const limited = await mcpPost(h.app, TOOLS_LIST, { token: w.tokens.b });
    expect(limited.headers.get('retry-after')).toBe('40');
    const body = await expectRpcError(limited, 429);
    expect(body.error).toMatchObject({ message: 'rate_limited' });
    // Per user: A is not affected by B's count.
    expect((await mcpPost(h.app, TOOLS_LIST, { token: w.tokens.a })).status).toBe(200);
    now += 40_000;
    expect((await mcpPost(h.app, TOOLS_LIST, { token: w.tokens.b })).status).toBe(200);
  });
});

describe('013b one message per request: no batches, no listen stream', () => {
  it('a JSON-RPC batch: 400 invalid_request, no tool runs and only one hit is counted', async () => {
    quiet();
    let now = Date.UTC(2032, 0, 1, 12, 0, 0);
    const h = createTestAuthApp(t.db, {}, { clock: () => new Date(now) });
    const batch = Array.from({ length: MCP_RATE_LIMIT.max + 5 }, (_, i) =>
      toolsCall('context', {}, i + 1),
    );
    const res = await mcpPost(h.app, batch, { token: w.tokens.b });
    const body = await expectRpcError(res, 400);
    expect(body.error).toEqual({ code: -32600, message: 'invalid_request' });
    // The batch cost one hit: the rest of the window is still available.
    for (let i = 1; i < MCP_RATE_LIMIT.max; i++) {
      expect((await mcpPost(h.app, TOOLS_LIST, { token: w.tokens.b })).status).toBe(200);
    }
    expect((await mcpPost(h.app, TOOLS_LIST, { token: w.tokens.b })).status).toBe(429);
    now += 60_000;
    expect((await mcpPost(h.app, TOOLS_LIST, { token: w.tokens.b })).status).toBe(200);
  });

  it('subscriptions/listen: no listChanged is advertised and the stream closes at once', async () => {
    quiet();
    const client = await connectMcp(w.h.app, w.tokens.a);
    try {
      expect(client.getServerCapabilities()?.tools).toEqual({ listChanged: false });
    } finally {
      await client.close();
    }
    const res = await mcpPost(
      w.h.app,
      {
        jsonrpc: '2.0',
        id: 9,
        method: 'subscriptions/listen',
        params: {
          notifications: { toolsListChanged: true },
          _meta: {
            'io.modelcontextprotocol/protocolVersion': MODERN,
            'io.modelcontextprotocol/clientCapabilities': {},
          },
        },
      },
      {
        token: w.tokens.a,
        headers: { 'mcp-protocol-version': MODERN, 'mcp-method': 'subscriptions/listen' },
      },
    );
    expect(res.status, await res.clone().text()).toBe(200);
    // The whole body arrives and ends: an open stream would never resolve.
    const text = await Promise.race([
      res.text(),
      new Promise<string>((_, reject) =>
        setTimeout(() => {
          reject(new Error('listen stream left open'));
        }, 2000),
      ),
    ]);
    expect(text).toContain('"resultType":"complete"');
    expect(text).not.toContain('"toolsListChanged":true');
  });
});

describe('013b protocol: the context tool on both eras', () => {
  it.each(['modern', 'legacy'] as const)('%s client: tools/list and context', async (era) => {
    quiet();
    const client = await connectMcp(w.h.app, w.tokens.a, era);
    try {
      const { tools } = await client.listTools();
      expect(tools.map((x) => x.name)).toEqual([
        'context',
        'plan_rules',
        'log',
        'recipes',
        'body',
        'prices',
      ]);
      const [tool] = tools;
      expect(tool?.annotations).toEqual({
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false,
      });
      expect(tool?.inputSchema).toMatchObject({
        type: 'object',
        properties: { detail: { type: 'string', enum: ['brief', 'full'] } },
        additionalProperties: false,
      });
      const brief = await client.callTool({ name: 'context', arguments: {} });
      expect(brief.isError).toBeFalsy();
      expect(textOf(brief)).toEqual({
        v: 1,
        today: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) as unknown,
        tz: 'Europe/Lisbon',
        me: { name: 'Pessoa A', role: 'owner' },
        household: { name: 'Casa 1', others: ['Pessoa B'] },
        plan: { active: null, draft: null },
        supplements: null,
        week: null,
        pending: [],
      });
      // Without supplements or a plan, full adds only an empty planFit (025h adds today's
      // supplement entries when there are any; 025d the plan-fit summary).
      const full = await client.callTool({ name: 'context', arguments: { detail: 'full' } });
      expect(textOf(full)).toEqual({
        ...(textOf(brief) as object),
        planFit: { kinds: [], muted: null, summary: null },
      });
    } finally {
      await client.close();
    }
  });

  it('strict input: unknown keys (personId, householdId, userId) are rejected', async () => {
    quiet();
    const client = await connectMcp(w.h.app, w.tokens.b);
    try {
      for (const key of ['personId', 'householdId', 'userId']) {
        const res = await client.callTool({ name: 'context', arguments: { [key]: w.ids.personA } });
        expect(res.isError).toBe(true);
        expect(JSON.stringify(res)).not.toContain('Pessoa');
      }
      const bad = await client.callTool({ name: 'context', arguments: { detail: 'everything' } });
      expect(bad.isError).toBe(true);
    } finally {
      await client.close();
    }
  });

  it('today is the Lisbon date of the injected clock', async () => {
    quiet();
    const h = createTestAuthApp(t.db, {}, { clock: () => new Date(Date.UTC(2026, 5, 30, 23, 30)) });
    const res = await mcpPost(h.app, toolsCall('context'), { token: w.tokens.a });
    const text = await res.text();
    expect(text).toContain('\\"today\\":\\"2026-07-01\\"');
  });

  it('a user without a household gets an isError tool result, not a 403', async () => {
    quiet();
    await t.query(`update person set user_id = null where id = '${w.ids.personC}'`);
    try {
      const client = await connectMcp(w.hc.app, w.tokens.c);
      try {
        const res = await client.callTool({ name: 'context', arguments: {} });
        expect(res.isError).toBe(true);
        expect(textOf(res)).toEqual({ error: 'no_household' });
      } finally {
        await client.close();
      }
    } finally {
      await t.query(`update person set user_id = '${w.users.c}' where id = '${w.ids.personC}'`);
    }
  });
});

describe('013b logging', () => {
  it('one content-free line per request: no token, id, client id, email, name or IP', async () => {
    const lines: string[] = [];
    const record = (...args: unknown[]) => {
      lines.push(args.map(String).join(' '));
    };
    for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, level).mockImplementation(record);
    }
    const ip = '203.0.113.77';
    const headers = { 'x-forwarded-for': ip };
    const client = await connectMcp(w.h.app, w.tokens.a);
    await client.listTools();
    await client.callTool({ name: 'context', arguments: {} });
    await client.callTool({ name: 'context', arguments: { personId: w.ids.personB } });
    await client.close();
    await mcpPost(w.h.app, toolsCall('context'), { token: 'not.a.jwt', headers });
    await mcpPost(w.h.app, toolsCall('context'), { token: w.tokens.a, headers });

    expect(lines.length).toBeGreaterThanOrEqual(5);
    for (const line of lines) {
      const parsed = JSON.parse(line) as Record<string, unknown>;
      expect(Object.keys(parsed)).toEqual(['evt', 'rpc', 'tool', 'status', 'ms']);
      expect(parsed.evt).toBe('mcp');
    }
    const all = lines.join('\n');
    for (const secret of [
      w.tokens.a,
      w.tokens.a.split('.')[1] ?? '',
      w.users.a,
      w.ids.personA,
      w.ids.personB,
      w.ids.h1,
      w.clientIds.a,
      USER_A.email,
      'Pessoa',
      'Casa',
      ip,
    ]) {
      expect(all).not.toContain(secret);
    }
    expect(lines.map((l) => (JSON.parse(l) as { tool: unknown }).tool)).toContain('context');
  });
});
