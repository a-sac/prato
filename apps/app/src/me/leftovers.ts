/**
 * Leftovers adapter (spec 032b): the only place that knows `/api/me/leftovers`. The router context
 * carries a `LeftoversApi`, so tests pass a fake. The parser is strict (a boolean, else a parse
 * error handled like a load error) and the write carries only `{ eatsLeftovers }`, never a person id.
 */
import type { LeftoverPref } from '@prato/domain';

export const leftoversKey = ['me', 'leftovers'] as const;

export type LeftoversResult =
  { ok: true; leftovers: LeftoverPref } | { ok: false; error: { status: number } | 'network' };

export interface LeftoversApi {
  /** `GET /api/me/leftovers`; throws on a network failure, a non-200 or a malformed body. */
  get(): Promise<LeftoverPref>;
  /** `PATCH /api/me/leftovers` with `{ eatsLeftovers }` only. */
  set(eatsLeftovers: boolean): Promise<LeftoversResult>;
}

export class LeftoversLoadError extends Error {
  override readonly name = 'LeftoversLoadError';
  constructor() {
    super('leftovers_unavailable');
  }
}

/** Strict parser for `{ leftovers: { eatsLeftovers } }`. Throws `LeftoversLoadError`. */
export function parseLeftovers(body: unknown): LeftoverPref {
  if (typeof body === 'object' && body !== null && !Array.isArray(body)) {
    const p = (body as { leftovers?: unknown }).leftovers;
    if (typeof p === 'object' && p !== null && !Array.isArray(p)) {
      const v = (p as { eatsLeftovers?: unknown }).eatsLeftovers;
      if (typeof v === 'boolean') return { eatsLeftovers: v };
    }
  }
  throw new LeftoversLoadError();
}

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export function createLeftoversApi(
  fetchImpl: FetchLike = (url, init) => fetch(url, init),
): LeftoversApi {
  async function send(method: string, body?: unknown): Promise<Response | 'network'> {
    try {
      return await fetchImpl('/api/me/leftovers', {
        method,
        credentials: 'same-origin',
        headers:
          body === undefined
            ? { accept: 'application/json' }
            : { accept: 'application/json', 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch {
      return 'network';
    }
  }
  const json = async (res: Response): Promise<unknown> => {
    try {
      return (await res.json()) as unknown;
    } catch {
      return undefined;
    }
  };

  return {
    async get() {
      const res = await send('GET');
      if (res === 'network' || res.status !== 200) {
        if (res !== 'network') await res.text().catch(() => undefined);
        throw new LeftoversLoadError();
      }
      return parseLeftovers(await json(res));
    },
    async set(eatsLeftovers) {
      const res = await send('PATCH', { eatsLeftovers });
      if (res === 'network') return { ok: false, error: 'network' };
      if (!res.ok) {
        await res.text().catch(() => undefined);
        return { ok: false, error: { status: res.status } };
      }
      try {
        return { ok: true, leftovers: parseLeftovers(await json(res)) };
      } catch {
        return { ok: false, error: { status: res.status } };
      }
    },
  };
}
