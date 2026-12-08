/**
 * Usual-portion adapter (spec 031b): the only place that knows `/api/me/portion`. The router
 * context carries a `PortionApi`, so tests pass a fake. The parser is strict (the scale must be on
 * the `PREF_SCALES` grid, else a parse error handled like a load error) and the write carries only
 * `{ scale }`, never a person id.
 */
import { PREF_SCALES } from '@prato/domain';
import type { PortionPref } from '@prato/domain';
import type { MessageKey } from '@/i18n';

export const portionKey = ['me', 'portion'] as const;

export type PortionResult =
  { ok: true; portion: PortionPref } | { ok: false; error: { status: number } | 'network' };

export interface PortionApi {
  /** `GET /api/me/portion`; throws on a network failure, a non-200 or a malformed body. */
  get(): Promise<PortionPref>;
  /** `PATCH /api/me/portion` with `{ scale }` only. */
  set(scale: number): Promise<PortionResult>;
}

export class PortionLoadError extends Error {
  override readonly name = 'PortionLoadError';
  constructor() {
    super('portion_unavailable');
  }
}

/** Option labels keyed by `String(scale)`; a test asserts it covers `PREF_SCALES` exactly. */
export const PORTION_LABEL: Record<string, MessageKey> = {
  '0.5': 'screens.me.portion.options.half',
  '0.75': 'screens.me.portion.options.threeQuarters',
  '1': 'screens.me.portion.options.one',
  '1.25': 'screens.me.portion.options.oneQuarter',
  '1.5': 'screens.me.portion.options.oneHalf',
  '1.75': 'screens.me.portion.options.oneThreeQuarters',
  '2': 'screens.me.portion.options.two',
};

/** Strict parser for `{ portion: { scale } }`. Throws `PortionLoadError`. */
export function parsePortion(body: unknown): PortionPref {
  if (typeof body === 'object' && body !== null && !Array.isArray(body)) {
    const p = (body as { portion?: unknown }).portion;
    if (typeof p === 'object' && p !== null && !Array.isArray(p)) {
      const scale = (p as { scale?: unknown }).scale;
      if (typeof scale === 'number' && PREF_SCALES.includes(scale)) return { scale };
    }
  }
  throw new PortionLoadError();
}

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export function createPortionApi(
  fetchImpl: FetchLike = (url, init) => fetch(url, init),
): PortionApi {
  async function send(method: string, body?: unknown): Promise<Response | 'network'> {
    try {
      return await fetchImpl('/api/me/portion', {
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
        throw new PortionLoadError();
      }
      return parsePortion(await json(res));
    },
    async set(scale) {
      const res = await send('PATCH', { scale });
      if (res === 'network') return { ok: false, error: 'network' };
      if (!res.ok) {
        await res.text().catch(() => undefined);
        return { ok: false, error: { status: res.status } };
      }
      try {
        return { ok: true, portion: parsePortion(await json(res)) };
      } catch {
        return { ok: false, error: { status: res.status } };
      }
    },
  };
}
