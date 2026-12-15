import { createHash, randomBytes } from 'node:crypto';
import type { Browser, PlaywrightWorkerArgs } from '@playwright/test';
import { expect } from './fixtures.ts';
import { CALLBACK, registerClient } from './oauth.ts';
import { ptPT } from '../src/i18n/pt-PT.ts';

// A minimal MCP client for the acceptance specs (spec 066a): a real DCR test client, the
// `/autorizar` consent screen in a browser, the PKCE token exchange, then JSON-RPC `tools/call`
// over `POST /mcp` with the bearer token. Nothing here reaches claude.ai or a real Claude.

/** The authorize URL (PKCE S256, bound to the MCP resource) and the verifier for the token call. */
export function authorizeRequest(
  clientId: string,
  resource: string,
): { path: string; verifier: string } {
  const verifier = randomBytes(32).toString('base64url');
  const q = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: CALLBACK,
    state: 'estado-e2e',
    scope: 'prato offline_access',
    resource,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
  });
  return { path: `/api/auth/oauth2/authorize?${q.toString()}`, verifier };
}

/** A JSON body, or the `data:` message of a Streamable HTTP event stream. */
export function parseRpcBody(text: string): unknown {
  const trimmed = text.trim();
  if (trimmed.startsWith('{')) return JSON.parse(trimmed) as unknown;
  const data = trimmed
    .split('\n')
    .filter((l) => l.startsWith('data:'))
    .map((l) => l.slice(5).trim())
    .join('');
  if (data === '') throw new Error('MCP response is neither JSON nor an event stream');
  return JSON.parse(data) as unknown;
}

export interface ToolReply {
  isError: boolean;
  /** The raw text block, for substring checks. */
  text: string;
  /** The text block parsed, or `null` when it is not JSON. */
  json: unknown;
}

/** The outcome of a `tools/call` message. A JSON-RPC error is a failure, not a tool outcome. */
export function toolReply(message: unknown): ToolReply {
  const m = message as {
    error?: { code: number; message: string };
    result?: { isError?: boolean; content?: { type: string; text?: string }[] };
  };
  if (m.error) throw new Error(`MCP error ${String(m.error.code)}: ${m.error.message}`);
  const text = (m.result?.content ?? []).map((c) => c.text ?? '').join('');
  let json: unknown;
  try {
    json = JSON.parse(text) as unknown;
  } catch {
    json = null;
  }
  return { isError: m.result?.isError === true, text, json };
}

export interface ClaudeSession {
  /** One `tools/call`; `text` is the raw response text, for sentinel scans. */
  call(tool: string, args?: Record<string, unknown>): Promise<ToolReply>;
  /** The HTTP status of a raw `tools/call` (gate checks). */
  status(tool: string, args?: Record<string, unknown>): Promise<number>;
  dispose(): Promise<void>;
}

interface ConnectArgs {
  browser: Browser;
  playwright: PlaywrightWorkerArgs['playwright'];
  baseURL: string | undefined;
  extraHTTPHeaders: Record<string, string> | undefined;
  /** The signed-in person's stored session (`STATE.a`). */
  storageState: string;
}

/** Connects like claude.ai would: register, authorize and consent as the person, exchange the code. */
export async function connectClaude(args: ConnectArgs): Promise<ClaudeSession> {
  const { browser, playwright, baseURL, extraHTTPHeaders, storageState } = args;
  const origin = baseURL ?? '';
  const clientId = await registerClient({ playwright, baseURL, extraHTTPHeaders });
  const { path, verifier } = authorizeRequest(clientId, `${origin}/mcp`);

  const ctx = await browser.newContext({
    storageState,
    ...(baseURL ? { baseURL } : {}),
    ...(extraHTTPHeaders ? { extraHTTPHeaders } : {}),
  });
  const seen: { code: string | null } = { code: null };
  try {
    const page = await ctx.newPage();
    await page.route('https://claude.ai/**', (route) => {
      seen.code = new URL(route.request().url()).searchParams.get('code');
      return route.fulfill({ status: 200, contentType: 'text/html', body: '<title>ok</title>' });
    });
    await page.goto(path);
    await page.getByRole('button', { name: ptPT.oauth.allow, exact: true }).click();
    await expect.poll(() => seen.code).not.toBeNull();
  } finally {
    await ctx.close();
  }

  // The token endpoint and `/mcp` are called server to server: no cookies, no Origin.
  const http = await playwright.request.newContext({
    storageState: { cookies: [], origins: [] },
    ...(baseURL ? { baseURL } : {}),
    ...(extraHTTPHeaders ? { extraHTTPHeaders } : {}),
  });
  const tokenRes = await http.post('/api/auth/oauth2/token', {
    form: {
      grant_type: 'authorization_code',
      code: seen.code ?? '',
      code_verifier: verifier,
      redirect_uri: CALLBACK,
      client_id: clientId,
      resource: `${origin}/mcp`,
    },
  });
  expect(tokenRes.status()).toBe(200);
  const { access_token } = (await tokenRes.json()) as { access_token: string };

  let id = 0;
  const post = (tool: string, toolArgs: Record<string, unknown>) =>
    http.post('/mcp', {
      headers: {
        authorization: `Bearer ${access_token}`,
        accept: 'application/json, text/event-stream',
      },
      data: {
        jsonrpc: '2.0',
        id: ++id,
        method: 'tools/call',
        params: { name: tool, arguments: toolArgs },
      },
    });
  return {
    async call(tool, toolArgs = {}) {
      const res = await post(tool, toolArgs);
      expect(res.status(), `${tool} over /mcp`).toBe(200);
      return toolReply(parseRpcBody(await res.text()));
    },
    async status(tool, toolArgs = {}) {
      return (await post(tool, toolArgs)).status();
    },
    dispose: () => http.dispose(),
  };
}
