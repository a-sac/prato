/**
 * Claude connections adapter (spec 014): the only place that knows `GET/DELETE /api/me/claude`
 * (013c). The router context carries a `ClaudeApi`, so tests pass a fake. The parser is strict and
 * fails closed: a malformed body throws, an unknown `client` maps to `unverified`, and only
 * `{ id, client, since }` is kept: `clientHost` and `clientName` are dropped (they are claims by
 * the registering app, never shown). Errors carry a status only: server text is never rendered.
 */
export type ConnectionClient = 'claude' | 'claudeLocal' | 'unverified';

export interface Connection {
  id: string;
  client: ConnectionClient;
  since: string;
}

export type ClaudeError = { status: number; code: string | undefined } | 'network';

export type RevokeResult = { ok: true } | { ok: false; error: ClaudeError };

export interface ClaudeApi {
  /** `GET /api/me/claude`; throws on a network failure, a non-200 or a malformed body. */
  list(): Promise<Connection[]>;
  /** `DELETE /api/me/claude/:id`, or `DELETE /api/me/claude` (all of the caller's) without an id. */
  revoke(id?: string): Promise<RevokeResult>;
}

export class ClaudeParseError extends Error {
  override readonly name = 'ClaudeParseError';
  constructor() {
    super('claude_malformed');
  }
}

export class ClaudeLoadError extends Error {
  override readonly name = 'ClaudeLoadError';
  constructor(readonly status: number) {
    super('claude_unavailable');
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function fail(): never {
  throw new ClaudeParseError();
}

const str = (v: unknown): string => (typeof v === 'string' ? v : fail());

function parseConnection(v: unknown): Connection {
  if (!isRecord(v)) fail();
  const client = str(v.client);
  return {
    id: str(v.id),
    client: client === 'claude' || client === 'claudeLocal' ? client : 'unverified',
    since: str(v.since),
  };
}

/** Strict `GET /api/me/claude` parser. Throws `ClaudeParseError`. */
export function parseConnections(body: unknown): Connection[] {
  if (!isRecord(body) || !Array.isArray(body.connections)) fail();
  return body.connections.map(parseConnection);
}

/** The connector URL for an origin: always `<origin>/mcp`. */
export function connectorUrl(origin: string): string {
  return new URL('/mcp', origin).href;
}

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

async function codeOf(res: Response): Promise<string | undefined> {
  try {
    const body: unknown = await res.json();
    if (!isRecord(body)) return undefined;
    return typeof body.code === 'string' ? body.code : undefined;
  } catch {
    return undefined;
  }
}

export function createClaudeApi(fetchImpl: FetchLike = (url, init) => fetch(url, init)): ClaudeApi {
  return {
    async list() {
      let res: Response;
      try {
        res = await fetchImpl('/api/me/claude', {
          method: 'GET',
          credentials: 'same-origin',
          headers: { accept: 'application/json' },
        });
      } catch {
        throw new ClaudeLoadError(0);
      }
      if (res.status !== 200) {
        await res.text().catch(() => undefined);
        throw new ClaudeLoadError(res.status);
      }
      let body: unknown;
      try {
        body = await res.json();
      } catch {
        return fail();
      }
      return parseConnections(body);
    },
    async revoke(id) {
      let res: Response;
      try {
        res = await fetchImpl(
          id === undefined ? '/api/me/claude' : `/api/me/claude/${encodeURIComponent(id)}`,
          {
            method: 'DELETE',
            credentials: 'same-origin',
            headers: { accept: 'application/json' },
          },
        );
      } catch {
        return { ok: false, error: 'network' };
      }
      if (res.ok) {
        await res.text().catch(() => undefined);
        return { ok: true };
      }
      return { ok: false, error: { status: res.status, code: await codeOf(res) } };
    },
  };
}
