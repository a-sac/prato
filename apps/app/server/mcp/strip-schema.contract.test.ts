/**
 * Spec 015c contract: `tools/list` through the real `/mcp` route carries no `$schema`, and nothing
 * else in a definition changes. PGlite, tokens from the scripted OAuth flow. Synthetic data only.
 */
import { createMcpHandler } from '@modelcontextprotocol/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestDb, type TestDb } from '../db/test/pglite.ts';
import { buildMcpServer } from './server.ts';
import { stripToolSchemaDialect } from './strip-schema.ts';
import { connectMcp, mcpPost, seedMcpWorld, TOOLS_LIST, type McpWorld } from './test/mcp-client.ts';

let t: TestDb;
let w: McpWorld;

beforeAll(async () => {
  t = await createTestDb();
  w = await seedMcpWorld(t.db);
});
afterAll(async () => {
  await t.close();
});

interface Def {
  name: string;
  inputSchema: Record<string, unknown>;
  outputSchema?: unknown;
}

function hasKey(value: unknown, key: string): boolean {
  if (Array.isArray(value)) return value.some((v) => hasKey(v, key));
  if (typeof value !== 'object' || value === null) return false;
  return Object.entries(value).some(([k, v]) => k === key || hasKey(v, key));
}

async function listedViaRoute(): Promise<Def[]> {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  const res = await mcpPost(w.h.app, TOOLS_LIST, { token: w.tokens.a });
  expect(res.status).toBe(200);
  return toolsOf(await res.text());
}

/** Tools from a JSON or SSE `tools/list` body. */
function toolsOf(text: string): Def[] {
  const json = text.startsWith('{') ? text : (/^data: (.*)$/m.exec(text)?.[1] ?? '');
  return (JSON.parse(json) as { result: { tools: Def[] } }).result.tools;
}

/** The SDK's own `tools/list`, before the route strips anything. */
async function listedRaw(): Promise<Def[]> {
  const handler = createMcpHandler(
    () =>
      buildMcpServer({
        sdb: () => Promise.resolve(null),
        clock: () => new Date(),
        timeZone: 'UTC',
      }),
    { legacy: 'stateless', responseMode: 'json' },
  );
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const res = await handler.fetch(
    new Request('http://x.test/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify(TOOLS_LIST),
    }),
    { authInfo: { token: '', clientId: '', scopes: ['prato'] } },
  );
  return toolsOf(await res.text());
}

describe('015c strip $schema from tools/list', () => {
  it('AC1: no definition has $schema at any level of its schemas', async () => {
    const tools = await listedViaRoute();
    expect(tools.length).toBeGreaterThan(0);
    for (const tool of tools) {
      expect(hasKey(tool.inputSchema, '$schema'), tool.name).toBe(false);
      expect(hasKey(tool.outputSchema, '$schema'), tool.name).toBe(false);
    }
  });

  it('AC1: the same holds for the SDK client on both eras', async () => {
    for (const era of ['modern', 'legacy'] as const) {
      const client = await connectMcp(w.h.app, w.tokens.a, era);
      try {
        const { tools } = await client.listTools();
        expect(tools.length).toBeGreaterThan(0);
        for (const tool of tools) expect(hasKey(tool, '$schema'), tool.name).toBe(false);
      } finally {
        await client.close();
      }
    }
  });

  it('AC2: every other field equals the pre-strip definition', async () => {
    const raw = await listedRaw();
    // The SDK does emit it, so the test is not vacuous.
    expect(raw.every((d) => '$schema' in d.inputSchema)).toBe(true);
    const expected = raw.map((d) => {
      const inputSchema = { ...d.inputSchema };
      delete inputSchema.$schema;
      return { ...d, inputSchema };
    });
    expect(await listedViaRoute()).toEqual(expected);
  });

  it('only top-level $schema is removed; other messages pass through', () => {
    const msg = {
      result: { tools: [{ name: 'a', inputSchema: { $schema: 'x', properties: { $schema: 1 } } }] },
    };
    expect(stripToolSchemaDialect(msg)).toEqual({
      result: { tools: [{ name: 'a', inputSchema: { properties: { $schema: 1 } } }] },
    });
    const other = { result: { content: [] } };
    expect(stripToolSchemaDialect(other)).toBe(other);
  });

  it('AC3: tools/call still rejects an invalid argument with the validation error', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const client = await connectMcp(w.h.app, w.tokens.a);
    try {
      const res = await client.callTool({ name: 'context', arguments: { detail: 'everything' } });
      expect(res.isError).toBe(true);
      expect(JSON.stringify(res)).toContain('Input validation error');
    } finally {
      await client.close();
    }
  });
});
