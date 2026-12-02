/**
 * In-memory MCP test client (spec 013b): the SDK v2 `Client` over `StreamableHTTPClientTransport`
 * whose `fetch` is bound to `app.request`, so tests (and the token-budget sources) exercise the real
 * `/mcp` route with a token from the scripted OAuth flow. No network. Synthetic data only.
 */
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { ORIGIN, type TestApp } from '../../auth/test/harness.ts';
import { issueTestToken, stubMetadataFetch } from '../../auth/test/oauth-flow.ts';
import type { Db } from '../../db/types.ts';
import type { AppOptions } from '../../app.ts';
import { seedLinkedHouseholds, USER_C, type Household } from '../../http/test/api.ts';
import { USER_A, USER_B } from '../../auth/test/harness.ts';

export const MCP_URL = `${ORIGIN}/mcp`;
export const MODERN = '2026-07-28';

export type Era = 'legacy' | 'modern';

export async function connectMcp(app: TestApp, token: string, era: Era = 'modern') {
  const client = new Client(
    { name: 'prato-test', version: '1.0.0' },
    { versionNegotiation: { mode: era === 'modern' ? { pin: MODERN } : 'legacy' } },
  );
  const transport = new StreamableHTTPClientTransport(new URL(MCP_URL), {
    fetch: (url, init) => Promise.resolve(app.request(String(url), init)),
    requestInit: { headers: { authorization: `Bearer ${token}` } },
  });
  await client.connect(transport);
  return client;
}

/** A raw `POST /mcp` (legacy JSON-RPC unless `headers` say otherwise). */
export function mcpPost(
  app: TestApp,
  body: unknown,
  opts: { token?: string; headers?: Record<string, string>; raw?: string } = {},
): Promise<Response> {
  return Promise.resolve(
    app.request(MCP_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
        ...opts.headers,
      },
      body: opts.raw ?? JSON.stringify(body),
    }),
  );
}

export const INITIALIZE = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'prato-test', version: '1.0.0' },
  },
};

export const TOOLS_LIST = { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} };

export function toolsCall(name: string, args: Record<string, unknown> = {}, id = 3) {
  return { jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } };
}

export interface McpWorld extends Household {
  tokens: { a: string; b: string; c: string };
  clientIds: { a: string; b: string; c: string };
}

/** A and B in H1 (app `h`), C in H2 (app `hc`), each with an MCP access token (CIMD client). */
export async function seedMcpWorld(
  db: Db,
  app: Pick<AppOptions, 'clock'> = {},
  rename?: (ids: Household['ids']) => Promise<void>,
): Promise<McpWorld> {
  const stub = stubMetadataFetch();
  const world = await seedLinkedHouseholds(db, {
    app: { ...app, fetchClientMetadata: stub.fetch },
  });
  if (rename) await rename(world.ids);
  const a = await issueTestToken(world.h.app, USER_A);
  const b = await issueTestToken(world.h.app, USER_B);
  const c = await issueTestToken(world.hc.app, USER_C);
  return {
    ...world,
    tokens: { a: a.accessToken, b: b.accessToken, c: c.accessToken },
    clientIds: { a: a.clientId, b: b.clientId, c: c.clientId },
  };
}

/** The single text block of a tool result, parsed. */
export function textOf(result: unknown): unknown {
  const content = (result as { content?: { type: string; text?: string }[] }).content ?? [];
  const [first] = content;
  return first?.type === 'text' ? JSON.parse(first.text ?? 'null') : undefined;
}
