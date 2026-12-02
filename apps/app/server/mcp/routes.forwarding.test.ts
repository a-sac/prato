/**
 * Spec 013b: what crosses from the `/mcp` route into the SDK. A probe tool reports the request the
 * SDK hands to tools (`ctx.http.req`): no `authorization`, `cookie` or `dpop` on either era. The
 * gate's scope resolver is lazy: `initialize` and `tools/list` never call it, a tool call calls it
 * once. No database; the gate is faked.
 */
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { McpServer } from '@modelcontextprotocol/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as z from 'zod';
import type { McpScopedDb } from '../db/scoped.ts';
import { forwardedHeaders, mcpRoutes } from './routes.ts';
import type { ToolDeps } from './server.ts';

vi.mock('./server.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('./server.ts')>();
  return {
    ...real,
    buildMcpServer: (deps: ToolDeps): McpServer => {
      const server = real.buildMcpServer(deps);
      server.registerTool(
        'probe',
        { description: 'test probe', inputSchema: z.strictObject({}) },
        (_args, ctx) => ({
          content: [
            {
              type: 'text',
              text: JSON.stringify([...(ctx.http?.req?.headers.keys() ?? [])]),
            },
          ],
        }),
      );
      return server;
    },
  };
});

const URL_MCP = 'http://localhost/mcp';
const SECRETS = {
  authorization: 'Bearer SECRET-TOKEN',
  cookie: 'prato.session_token=abc',
  dpop: 'proof',
  'x-forwarded-for': '203.0.113.9',
};

afterEach(() => {
  vi.restoreAllMocks();
});

function world() {
  const scope = vi.fn(() => Promise.resolve(null as McpScopedDb | null));
  const app = mcpRoutes({
    gate: () => Promise.resolve({ ok: true, sdb: scope }),
    clock: () => new Date('2026-12-02T12:00:00Z'),
    timeZone: 'Europe/Lisbon',
  });
  return { app, scope };
}

async function connect(app: ReturnType<typeof world>['app'], era: 'legacy' | 'modern') {
  const client = new Client(
    { name: 'prato-test', version: '1.0.0' },
    { versionNegotiation: { mode: era === 'modern' ? { pin: '2026-07-28' } : 'legacy' } },
  );
  const transport = new StreamableHTTPClientTransport(new URL(URL_MCP), {
    fetch: (url, init) => {
      const u = new URL(String(url));
      return Promise.resolve(app.request(u.pathname.replace(/^\/mcp/, '') || '/', init));
    },
    requestInit: { headers: SECRETS },
  });
  await client.connect(transport);
  return client;
}

describe('013b /mcp forwards no credentials to the SDK', () => {
  it('forwardedHeaders keeps only content-type, accept and mcp-*', () => {
    const out = forwardedHeaders(
      new Headers({
        ...SECRETS,
        'content-type': 'application/json',
        accept: 'application/json',
        'content-length': '10',
        'mcp-protocol-version': '2026-07-28',
        'mcp-method': 'tools/call',
      }),
    );
    expect([...out.keys()].sort()).toEqual([
      'accept',
      'content-type',
      'mcp-method',
      'mcp-protocol-version',
    ]);
  });

  for (const era of ['legacy', 'modern'] as const) {
    it(`${era}: a tool sees no authorization, cookie or dpop; scope resolves lazily`, async () => {
      vi.spyOn(console, 'log').mockImplementation(() => undefined);
      const { app, scope } = world();
      const client = await connect(app, era);
      await client.listTools();
      expect(scope).not.toHaveBeenCalled();

      const res = await client.callTool({ name: 'probe', arguments: {} });
      const [first] = res.content as { type: string; text: string }[];
      const seen = JSON.parse(first?.text ?? '[]') as string[];
      expect(seen).toContain('content-type');
      for (const name of Object.keys(SECRETS)) expect(seen).not.toContain(name);
      expect(scope).not.toHaveBeenCalled();

      await client.callTool({ name: 'context', arguments: {} });
      expect(scope).toHaveBeenCalledTimes(1);
      await client.close();
    });
  }
});
