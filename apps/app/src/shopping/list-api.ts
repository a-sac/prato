/**
 * Shopping list adapter (spec 042d): the only place that knows `GET /api/shopping`,
 * `POST /api/shopping/ops` (042b) and `POST /api/shopping/:start/generate` (042c). Parsers are
 * strict and fail closed. Errors carry a status and a code only: server text is never rendered.
 * `If-None-Match` is sent on reads; a 304 answers with the last body.
 */
import { AISLES, INGREDIENT_UNITS, ORIGINS } from '@prato/domain';
import type { Aisle, IngredientUnit, IsoDate, ListOp, Origin } from '@prato/domain';

export type ListWeekStatus = 'none' | 'proposta' | 'aprovada';

export interface ListWeek {
  start: IsoDate;
  status: ListWeekStatus;
  list: { rev: number; generatedAt: string; weekChanged: boolean } | null;
}

export interface ListItemBody {
  id: string;
  start: IsoDate | null;
  key: string;
  name: string;
  aisle: Aisle;
  unit: IngredientUnit;
  qty: number | null;
  packs: { size: number; count: number }[];
  cooked: boolean;
  check: boolean;
  origins: Origin[];
  uses: string[];
  checked: boolean;
  atHome: boolean;
}

export interface ShoppingBody {
  weeks: [ListWeek, ListWeek];
  items: ListItemBody[];
  recipes: Record<string, string>;
}

export type ShoppingError = 'network' | { status: number; code?: string | undefined };

export type OpsResult =
  { ok: true; body: ShoppingBody; ignored: number } | { ok: false; error: ShoppingError };
export type GenerateResult = { ok: true; body: ShoppingBody } | { ok: false; error: ShoppingError };

export interface ShoppingApi {
  /** `GET /api/shopping`; throws on a network failure, a non-200/304 or a malformed body. */
  get(): Promise<ShoppingBody>;
  /** `POST /api/shopping/ops`; never throws. */
  ops(ops: readonly ListOp[]): Promise<OpsResult>;
  /** `POST /api/shopping/:start/generate`; never throws. */
  generate(start: IsoDate, rev: number | null): Promise<GenerateResult>;
}

export class ShoppingParseError extends Error {
  override readonly name = 'ShoppingParseError';
  constructor() {
    super('shopping_malformed');
  }
}

export class ShoppingLoadError extends Error {
  override readonly name = 'ShoppingLoadError';
  constructor(readonly status: number) {
    super(`shopping_load_${String(status)}`);
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const fail = (): never => {
  throw new ShoppingParseError();
};
const str = (v: unknown): string => (typeof v === 'string' ? v : fail());
const bool = (v: unknown): boolean => (typeof v === 'boolean' ? v : fail());
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : fail());
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? (v as unknown[]) : fail());
function oneOf<T extends string>(values: readonly T[], v: unknown): T {
  return (values as readonly unknown[]).includes(v) ? (v as T) : fail();
}
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const iso = (v: unknown): IsoDate => {
  const s = str(v);
  return ISO.test(s) ? s : fail();
};

function parseWeek(v: unknown): ListWeek {
  if (!isRecord(v)) return fail();
  let list: ListWeek['list'] = null;
  if (v.list !== null) {
    if (!isRecord(v.list)) return fail();
    list = {
      rev: num(v.list.rev),
      generatedAt: str(v.list.generatedAt),
      weekChanged: bool(v.list.weekChanged),
    };
  }
  return {
    start: iso(v.start),
    status: oneOf<ListWeekStatus>(['none', 'proposta', 'aprovada'], v.status),
    list,
  };
}

function parseItem(v: unknown): ListItemBody {
  if (!isRecord(v)) return fail();
  const key = str(v.key);
  if (!/^(food|name):./.test(key)) fail();
  return {
    id: str(v.id),
    start: v.start === null ? null : iso(v.start),
    key,
    name: str(v.name),
    aisle: oneOf<Aisle>(AISLES, v.aisle),
    unit: oneOf<IngredientUnit>(INGREDIENT_UNITS, v.unit),
    qty: v.qty === null ? null : num(v.qty),
    packs: arr(v.packs).map((p) => {
      if (!isRecord(p)) return fail();
      return { size: num(p.size), count: num(p.count) };
    }),
    cooked: bool(v.cooked),
    check: bool(v.check),
    origins: arr(v.origins).map((o) => oneOf<Origin>(ORIGINS, o)),
    uses: arr(v.uses).map(str),
    checked: bool(v.checked),
    atHome: bool(v.atHome),
  };
}

/** Strict `GET /api/shopping` parser. Throws `ShoppingParseError`. */
export function parseShopping(body: unknown): ShoppingBody {
  if (!isRecord(body)) return fail();
  const weeks = arr(body.weeks).map(parseWeek);
  const [a, b] = weeks;
  if (weeks.length !== 2 || !a || !b || !isRecord(body.recipes)) return fail();
  const recipes: Record<string, string> = {};
  for (const [id, name] of Object.entries(body.recipes)) recipes[id] = str(name);
  return { weeks: [a, b], items: arr(body.items).map(parseItem), recipes };
}

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

const JSON_HEADERS = { accept: 'application/json', 'content-type': 'application/json' };

async function readJson(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    return undefined;
  }
}

const codeOf = (body: unknown): string | undefined =>
  isRecord(body) && typeof body.code === 'string' ? body.code : undefined;

export function createShoppingApi(
  fetchImpl: FetchLike = (url, init) => fetch(url, init),
): ShoppingApi {
  let cached: { etag: string; body: ShoppingBody } | null = null;
  return {
    async get() {
      let res: Response;
      try {
        res = await fetchImpl('/api/shopping', {
          method: 'GET',
          credentials: 'same-origin',
          headers: {
            accept: 'application/json',
            ...(cached ? { 'if-none-match': cached.etag } : {}),
          },
        });
      } catch {
        throw new ShoppingLoadError(0);
      }
      if (res.status === 304 && cached) return cached.body;
      if (res.status !== 200) throw new ShoppingLoadError(res.status);
      const body = parseShopping(await res.json().catch(() => fail()));
      const etag = res.headers.get('etag');
      cached = etag ? { etag, body } : null;
      return body;
    },
    async ops(ops) {
      let res: Response;
      try {
        res = await fetchImpl('/api/shopping/ops', {
          method: 'POST',
          credentials: 'same-origin',
          headers: JSON_HEADERS,
          body: JSON.stringify({ ops }),
        });
      } catch {
        return { ok: false, error: 'network' };
      }
      const json = await readJson(res);
      if (res.status !== 200)
        return { ok: false, error: { status: res.status, code: codeOf(json) } };
      try {
        const ignored = isRecord(json) ? num(json.ignored) : fail();
        return { ok: true, body: parseShopping(json), ignored };
      } catch {
        return { ok: false, error: { status: res.status } };
      }
    },
    async generate(start, rev) {
      let res: Response;
      try {
        res = await fetchImpl(`/api/shopping/${encodeURIComponent(start)}/generate`, {
          method: 'POST',
          credentials: 'same-origin',
          headers: JSON_HEADERS,
          body: JSON.stringify({ rev }),
        });
      } catch {
        return { ok: false, error: 'network' };
      }
      const json = await readJson(res);
      if (res.status !== 200)
        return { ok: false, error: { status: res.status, code: codeOf(json) } };
      try {
        return { ok: true, body: parseShopping(json) };
      } catch {
        return { ok: false, error: { status: res.status } };
      }
    },
  };
}
