/**
 * Food preferences adapter (spec 028, ADR-110): the only place that knows the caller's own
 * `GET /api/me/food-prefs` and `POST /api/me/food-prefs/ops` (028b). No person id is ever sent.
 * The router context carries a `PrefsApi`, so tests pass a fake. Bodies are parsed strictly through
 * the domain's `loadFoodPrefs`; errors are `{ status, code }` only: server text is never rendered.
 */
import { loadFoodPrefs } from '@prato/domain';
import type { FoodPrefsOp, ValidFoodPrefs } from '@prato/domain';

export interface StoredPrefs {
  prefs: ValidFoodPrefs;
  rev: number;
  /** The caller has an active plan, so the plan decides their breakfast and snacks. */
  planSlots: boolean;
}

export interface PrefsHttpError {
  status: number;
  code: string | undefined;
}

export type PrefsOpsResult =
  | { ok: true; prefs: ValidFoodPrefs; rev: number }
  | { ok: false; error: PrefsHttpError | 'network' };

export interface PrefsApi {
  /** Throws `PrefsLoadError` on a network failure or a non-200, `PrefsParseError` on a bad body. */
  get(): Promise<StoredPrefs>;
  ops(ops: FoodPrefsOp[]): Promise<PrefsOpsResult>;
}

export class PrefsParseError extends Error {
  override readonly name = 'PrefsParseError';
  constructor() {
    super('prefs_malformed');
  }
}

/** `status` 0 = network. */
export class PrefsLoadError extends Error {
  override readonly name = 'PrefsLoadError';
  constructor(readonly status: number) {
    super('prefs_unavailable');
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function parseDoc(body: unknown): { prefs: ValidFoodPrefs; rev: number } {
  if (!isRecord(body)) throw new PrefsParseError();
  const { prefs, rev } = body;
  if (typeof rev !== 'number' || !Number.isInteger(rev) || rev < 0) throw new PrefsParseError();
  // `null` would load as defaults: the server always sends a document.
  if (!isRecord(prefs)) throw new PrefsParseError();
  const loaded = loadFoodPrefs(prefs);
  if (!loaded.ok) throw new PrefsParseError();
  return { prefs: loaded.value, rev };
}

/** Strict parser for the GET body: exactly `prefs`, `rev` and `planSlots` are kept. */
export function parsePrefsGet(body: unknown): StoredPrefs {
  const doc = parseDoc(body);
  const planSlots = (body as Record<string, unknown>).planSlots;
  if (typeof planSlots !== 'boolean') throw new PrefsParseError();
  return { ...doc, planSlots };
}

/** Strict parser for the write body `{ prefs, rev }`. */
export const parsePrefsWrite = parseDoc;

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

async function jsonOf(res: Response): Promise<unknown> {
  try {
    return (await res.json()) as unknown;
  } catch {
    return undefined;
  }
}

const URL = '/api/me/food-prefs';

export function createPrefsApi(fetchImpl: FetchLike = (url, init) => fetch(url, init)): PrefsApi {
  return {
    async get() {
      let res: Response;
      try {
        res = await fetchImpl(URL, {
          credentials: 'same-origin',
          headers: { accept: 'application/json' },
        });
      } catch {
        throw new PrefsLoadError(0);
      }
      if (res.status !== 200) {
        await res.text().catch(() => undefined);
        throw new PrefsLoadError(res.status);
      }
      return parsePrefsGet(await jsonOf(res));
    },
    async ops(ops) {
      let res: Response;
      try {
        res = await fetchImpl(`${URL}/ops`, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { accept: 'application/json', 'content-type': 'application/json' },
          body: JSON.stringify({ ops }),
        });
      } catch {
        return { ok: false, error: 'network' };
      }
      const body = await jsonOf(res);
      if (res.ok) {
        try {
          return { ok: true, ...parsePrefsWrite(body) };
        } catch {
          return { ok: false, error: { status: res.status, code: undefined } };
        }
      }
      const code = isRecord(body) && typeof body.code === 'string' ? body.code : undefined;
      return { ok: false, error: { status: res.status, code } };
    },
  };
}
