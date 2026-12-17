/**
 * `POST /mcp` (spec 013b): Streamable HTTP through the SDK v2 `createMcpHandler`, stateless, JSON
 * responses, serving both 2026-07-28 and 2025-era clients. Every request passes the injected gate
 * (origin, bearer token, grant, scope, per-user limit) before the SDK sees it; the gate hands back
 * only the caller's capability. One content-free log line per request.
 */
import { type AuthInfo, createMcpHandler } from '@modelcontextprotocol/server';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { McpScopedDb } from '../db/scoped.ts';
import { errorLogLine } from '../http/errors.ts';
import { rpcError } from '../http/rpc-error.ts';
import { stripToolSchemaDialect } from './strip-schema.ts';
import { buildMcpServer, TOOL_NAMES, type ToolDeps } from './server.ts';

/**
 * What the gate decided: a memoised resolver of the caller's capability (null without a household),
 * called only by tools that touch data, or a response.
 */
export type McpGateResult =
  { ok: true; sdb: () => Promise<McpScopedDb | null> } | { ok: false; res: Response };
/** Reads only the request's headers; never its body. */
export type McpGate = (req: Request) => Promise<McpGateResult>;

export const MAX_MCP_BODY_BYTES = 262_144;

/**
 * The only inbound headers the SDK sees. The SDK hands the request to every tool (`ctx.http.req`),
 * so `authorization`, `cookie`, `dpop` and anything else stay behind (ADR-061: no token reaches
 * `server/mcp/**`).
 */
const FORWARDED_HEADERS = ['content-type', 'accept'];

export function forwardedHeaders(inbound: Headers): Headers {
  const out = new Headers();
  for (const [name, value] of inbound) {
    if (FORWARDED_HEADERS.includes(name) || name.startsWith('mcp-')) out.set(name, value);
  }
  return out;
}

export interface McpRoutesOptions {
  /** null when auth or the database is unconfigured: every request answers 503. */
  gate: McpGate | null;
  clock: () => Date;
  timeZone: string;
  /** Monotonic-enough ms source for the log line; defaults to `performance.now`. */
  now?: () => number;
}

/** The only JSON-RPC methods logged by name; anything else (caller-chosen text) logs as `other`. */
const LOGGED_RPC_METHODS: readonly string[] = [
  'initialize',
  'notifications/initialized',
  'ping',
  'tools/list',
  'tools/call',
  'prompts/list',
  'prompts/get',
  'server/discover',
  'subscriptions/listen',
];

/** The JSON-RPC method and tool name of a body, for the log: only known shapes, never values. */
export function logFields(body: unknown): { rpc: string | null; tool: string | null } {
  if (Array.isArray(body)) return { rpc: 'batch', tool: null };
  if (typeof body !== 'object' || body === null) return { rpc: null, tool: null };
  const { method, params } = body as { method?: unknown; params?: unknown };
  const rpc =
    typeof method === 'string' ? (LOGGED_RPC_METHODS.includes(method) ? method : 'other') : null;
  if (rpc !== 'tools/call') return { rpc, tool: null };
  const name =
    typeof params === 'object' && params !== null ? (params as { name?: unknown }).name : undefined;
  return { rpc, tool: typeof name === 'string' && TOOL_NAMES.includes(name) ? name : 'unknown' };
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * Per-request tool deps travel on the `authInfo` object, which the SDK passes through to the
 * factory untouched on both eras. It carries no token or client id.
 */
const deps = new WeakMap<AuthInfo, ToolDeps>();

/**
 * One stateless SDK handler per process, built at import: the SDK prints a `responseMode: 'json'`
 * warning on every construction, so building it per app (or per request) would add that line to
 * request logs. It holds nothing per caller.
 */
const handler = createMcpHandler(
  ({ authInfo }) => {
    const d = authInfo ? deps.get(authInfo) : undefined;
    if (!d) throw new Error('mcp_deps_missing');
    return buildMcpServer(d);
  },
  {
    legacy: 'stateless',
    responseMode: 'json',
    maxRequestBodySize: MAX_MCP_BODY_BYTES,
    onerror: (e) => {
      console.error(JSON.stringify({ evt: 'mcp_error', err: errorLogLine(e) }));
    },
  },
);

/** Spec 015c: rewrite a `tools/list` response (JSON or SSE `data:` lines) without `$schema` keys. */
async function stripToolsList(res: Response): Promise<Response> {
  const type = res.headers.get('content-type') ?? '';
  const sse = type.includes('text/event-stream');
  if (res.status !== 200 || !(sse || type.includes('application/json'))) return res;
  const headers = new Headers(res.headers);
  headers.delete('content-length');
  const text = await res.text();
  const rewrite = (json: string) => {
    const message = parse(json);
    return message === undefined ? json : JSON.stringify(stripToolSchemaDialect(message));
  };
  const out = sse
    ? text.replace(/^data: (.*)$/gm, (_line, json: string) => `data: ${rewrite(json)}`)
    : rewrite(text);
  return new Response(out, { status: res.status, headers });
}

export function mcpRoutes({
  gate,
  clock,
  timeZone,
  now = () => performance.now(),
}: McpRoutesOptions): Hono {
  const app = new Hono();
  app.post(
    '/',
    bodyLimit({
      maxSize: MAX_MCP_BODY_BYTES,
      onError: () => rpcError(413, 'request body too large'),
    }),
    async (c) => {
      const started = now();
      let fields: ReturnType<typeof logFields> = { rpc: null, tool: null };
      let res: Response;
      try {
        if (!gate) {
          res = rpcError(503, 'unavailable');
        } else {
          const verdict = await gate(c.req.raw);
          if (!verdict.ok) {
            res = verdict.res;
          } else {
            const text = await c.req.text();
            const body = parse(text);
            fields = logFields(body);
            // No JSON-RPC batches (removed in MCP 2025-06-18): one HTTP request is one message, so
            // the per-user limit counts tool calls and every call is logged by name.
            if (Array.isArray(body)) {
              res = rpcError(400, 'invalid_request', {}, -32600);
            } else {
              const authInfo: AuthInfo = { token: '', clientId: '', scopes: ['prato'] };
              deps.set(authInfo, { sdb: verdict.sdb, clock, timeZone });
              const req = new Request(c.req.url, {
                method: 'POST',
                headers: forwardedHeaders(c.req.raw.headers),
                body: text,
                signal: c.req.raw.signal,
              });
              res = await handler.fetch(req, { authInfo });
              if (fields.rpc === 'tools/list') res = await stripToolsList(res);
            }
          }
        }
      } catch (e) {
        console.error(errorLogLine(e));
        res = rpcError(500, 'internal');
      }
      console.log(
        JSON.stringify({
          evt: 'mcp',
          rpc: fields.rpc,
          tool: fields.tool,
          status: res.status,
          ms: Math.round(now() - started),
        }),
      );
      const out = new Response(res.body, res);
      out.headers.set('cache-control', 'no-store');
      // No CORS (ADR-061): browsers on other origins get nothing readable, not even the challenge.
      for (const name of [...out.headers.keys()]) {
        if (name.startsWith('access-control-')) out.headers.delete(name);
      }
      return out;
    },
  );
  // Stateless: no SSE stream to open (GET) and no session to end (DELETE).
  app.all('/', () => rpcError(405, 'method not allowed', { allow: 'POST' }));
  return app;
}
