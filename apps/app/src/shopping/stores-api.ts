/**
 * Stores adapter (spec 060d): the only place that knows `/api/stores` (060b). Parsers are strict
 * and fail closed. Errors carry a status and code only: server text is never rendered.
 */
export interface Store {
  id: string;
  name: string;
}

export type StoresError = 'network' | { status: number; code?: string | undefined };
export type StoreResult =
  { ok: true; store: Store; created: boolean } | { ok: false; error: StoresError };
export type StoreDone = { ok: true } | { ok: false; error: StoresError };

export interface StoresApi {
  /** `GET /api/stores`; throws on a network failure, a non-200 or a malformed body. */
  list: () => Promise<Store[]>;
  /** `POST /api/stores`: creates, or returns/restores the same name. Never throws. */
  create: (name: string) => Promise<StoreResult>;
  /** `PATCH /api/stores/:id`. Never throws. */
  rename: (id: string, name: string) => Promise<StoreResult>;
  /** `DELETE /api/stores/:id` (archives). Never throws. */
  archive: (id: string) => Promise<StoreDone>;
}

export class StoresLoadError extends Error {
  override readonly name = 'StoresLoadError';
  constructor(readonly status: number) {
    super(`stores_load_${String(status)}`);
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export function parseStore(v: unknown): Store {
  if (!isRecord(v) || typeof v.id !== 'string' || typeof v.name !== 'string') {
    throw new StoresLoadError(200);
  }
  return { id: v.id, name: v.name };
}

/** Strict `GET /api/stores` parser. */
export function parseStoreList(body: unknown): Store[] {
  if (!isRecord(body) || !Array.isArray(body.stores)) throw new StoresLoadError(200);
  return (body.stores as unknown[]).map(parseStore);
}

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export function createStoresApi(fetchImpl: FetchLike = (url, init) => fetch(url, init)): StoresApi {
  async function send(
    url: string,
    method: string,
    body?: unknown,
  ): Promise<{ status: number; body: unknown } | null> {
    let res: Response;
    try {
      res = await fetchImpl(url, {
        method,
        credentials: 'same-origin',
        headers: {
          accept: 'application/json',
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch {
      return null;
    }
    const json: unknown = await res.json().catch(() => undefined);
    return { status: res.status, body: json };
  }
  const failure = (r: { status: number; body: unknown }): { ok: false; error: StoresError } => ({
    ok: false,
    error: {
      status: r.status,
      code: isRecord(r.body) && typeof r.body.code === 'string' ? r.body.code : undefined,
    },
  });
  async function save(url: string, method: string, name: string): Promise<StoreResult> {
    const r = await send(url, method, { name });
    if (!r) return { ok: false, error: 'network' };
    if (r.status === 200 || r.status === 201) {
      try {
        if (!isRecord(r.body)) throw new StoresLoadError(r.status);
        return {
          ok: true,
          store: parseStore(r.body.store),
          created: r.body.created === true,
        };
      } catch {
        return { ok: false, error: { status: r.status } };
      }
    }
    return failure(r);
  }
  return {
    list: async () => {
      const r = await send('/api/stores', 'GET');
      if (!r) throw new StoresLoadError(0);
      if (r.status !== 200) throw new StoresLoadError(r.status);
      return parseStoreList(r.body);
    },
    create: (name) => save('/api/stores', 'POST', name),
    rename: (id, name) => save(`/api/stores/${encodeURIComponent(id)}`, 'PATCH', name),
    archive: async (id) => {
      const r = await send(`/api/stores/${encodeURIComponent(id)}`, 'DELETE');
      if (!r) return { ok: false, error: 'network' };
      return r.status === 204 ? { ok: true } : failure(r);
    },
  };
}
