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

export type PriceUnit = 'g' | 'ml' | 'unit';
export type PriceSource = 'manual' | 'receipt' | 'claude' | 'web';
export type PriceConfidence = 'high' | 'medium' | 'low';
export type PriceFreshness = 'fresh' | 'aging' | 'stale';

/** The effective regular price of a store product (060c `Summary`). */
export interface PriceSummary {
  pointId: string;
  priceCents: number;
  unitPrice: { cents: number; per: 'kg' | 'l' | 'unit' };
  observedOn: string;
  source: PriceSource;
  confidence: PriceConfidence;
  freshness: PriceFreshness;
  promo: { priceCents: number; until: string; minPacks: number } | null;
}

export interface StoreProduct {
  storeProductId: string;
  key: string;
  name: string;
  label: string | null;
  unit: PriceUnit;
  packSize: number;
  loose: boolean;
  price: PriceSummary | null;
}

export interface StorePrices {
  store: Store;
  products: StoreProduct[];
}

/** Body of `POST /api/prices` (the unit comes from the catalog product on the server). */
export interface PriceInput {
  storeId: string;
  key: string;
  packSize?: number;
  loose?: boolean;
  label?: string | null;
  priceCents: number;
  observedOn?: string;
  promoUntil?: string;
  promoMinPacks?: number;
  confirm?: boolean;
}

export type RecordPriceResult =
  | { ok: true; storeProductId: string }
  | {
      ok: false;
      error: StoresError;
      /** Set on a 409 `PRICE_JUMP`: the current price the new one differs from. */
      previous?: PriceSummary | null;
    };

export interface StoresApi {
  /** `GET /api/stores`; throws on a network failure, a non-200 or a malformed body. */
  list: () => Promise<Store[]>;
  /** `POST /api/stores`: creates, or returns/restores the same name. Never throws. */
  create: (name: string) => Promise<StoreResult>;
  /** `PATCH /api/stores/:id`. Never throws. */
  rename: (id: string, name: string) => Promise<StoreResult>;
  /** `DELETE /api/stores/:id` (archives). Never throws. */
  archive: (id: string) => Promise<StoreDone>;
  /** `GET /api/stores/:id/prices` (060c); throws on a network failure, a non-200 or a bad body. */
  prices: (id: string) => Promise<StorePrices>;
  /** `POST /api/prices` (060c). Never throws. */
  recordPrice: (input: PriceInput) => Promise<RecordPriceResult>;
  /** `DELETE /api/prices/:id`. Never throws. */
  deletePrice: (pointId: string) => Promise<StoreDone>;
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

const str = (v: unknown): string => {
  if (typeof v !== 'string') throw new StoresLoadError(200);
  return v;
};
const num = (v: unknown): number => {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new StoresLoadError(200);
  return v;
};
const oneOf = <T extends string>(v: unknown, set: readonly T[]): T => {
  const found = set.find((x) => x === v);
  if (found === undefined) throw new StoresLoadError(200);
  return found;
};

export function parseSummary(v: unknown): PriceSummary | null {
  if (v === null) return null;
  if (!isRecord(v) || !isRecord(v.unitPrice)) throw new StoresLoadError(200);
  const promo = v.promo;
  return {
    pointId: str(v.pointId),
    priceCents: num(v.priceCents),
    unitPrice: {
      cents: num(v.unitPrice.cents),
      per: oneOf(v.unitPrice.per, ['kg', 'l', 'unit'] as const),
    },
    observedOn: str(v.observedOn),
    source: oneOf(v.source, ['manual', 'receipt', 'claude', 'web'] as const),
    confidence: oneOf(v.confidence, ['high', 'medium', 'low'] as const),
    freshness: oneOf(v.freshness, ['fresh', 'aging', 'stale'] as const),
    promo:
      promo === null || promo === undefined
        ? null
        : isRecord(promo)
          ? {
              priceCents: num(promo.priceCents),
              until: str(promo.until),
              minPacks: num(promo.minPacks),
            }
          : (() => {
              throw new StoresLoadError(200);
            })(),
  };
}

/** Strict `GET /api/stores/:id/prices` parser. */
export function parseStorePrices(body: unknown): StorePrices {
  if (!isRecord(body) || !Array.isArray(body.products)) throw new StoresLoadError(200);
  return {
    store: parseStore(body.store),
    products: (body.products as unknown[]).map((p) => {
      if (!isRecord(p)) throw new StoresLoadError(200);
      return {
        storeProductId: str(p.storeProductId),
        key: str(p.key),
        name: str(p.name),
        label: p.label === null ? null : str(p.label),
        unit: oneOf(p.unit, ['g', 'ml', 'unit'] as const),
        packSize: num(p.packSize),
        loose: p.loose === true,
        price: parseSummary(p.price ?? null),
      };
    }),
  };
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
    prices: async (id) => {
      const r = await send(`/api/stores/${encodeURIComponent(id)}/prices`, 'GET');
      if (!r) throw new StoresLoadError(0);
      if (r.status !== 200) throw new StoresLoadError(r.status);
      return parseStorePrices(r.body);
    },
    recordPrice: async (input) => {
      const r = await send('/api/prices', 'POST', input);
      if (!r) return { ok: false, error: 'network' };
      if (r.status === 201 && isRecord(r.body) && typeof r.body.storeProductId === 'string') {
        return { ok: true, storeProductId: r.body.storeProductId };
      }
      const failed = failure(r);
      if (r.status === 409 && isRecord(r.body) && r.body.code === 'PRICE_JUMP') {
        try {
          return { ...failed, previous: parseSummary(r.body.previous ?? null) };
        } catch {
          return failed;
        }
      }
      return failed;
    },
    deletePrice: async (pointId) => {
      const r = await send(`/api/prices/${encodeURIComponent(pointId)}`, 'DELETE');
      if (!r) return { ok: false, error: 'network' };
      return r.status === 204 ? { ok: true } : failure(r);
    },
  };
}
