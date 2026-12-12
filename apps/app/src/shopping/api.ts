/**
 * Products adapter (spec 041d): the only place that knows `GET /api/products` and
 * `POST /api/products` (041c). Parsers are strict and fail closed. Errors carry a status only:
 * server text is never rendered.
 */
import { AISLES, INGREDIENT_UNITS, RECURRING_EVERY } from '@prato/domain';
import type { Aisle, HouseholdProduct, IngredientUnit, Product, Recurring } from '@prato/domain';

export interface ProductsApi {
  /** `GET /api/products`; throws on a network failure, a non-200 or a malformed body. */
  list(): Promise<HouseholdProduct[]>;
  /** `POST /api/products` with `{ name }`; never throws. */
  create(name: string): Promise<CreateProductResult>;
  /** `PATCH /api/products/:key` with `{ recurring }` (`null` stops repeating); never throws. */
  setRecurring(key: string, recurring: RecurringInput | null): Promise<SetRecurringResult>;
}

export interface RecurringInput {
  everyWeeks: Recurring['everyWeeks'];
  qty: number;
}

export type SetRecurringResult =
  { ok: true; row: HouseholdProduct } | { ok: false; error: ProductsError };

export type ProductsError = 'network' | { status: number; code?: string | undefined };

export type CreateProductResult =
  { ok: true; product: Product; created: boolean } | { ok: false; error: ProductsError };

export class ProductsParseError extends Error {
  override readonly name = 'ProductsParseError';
  constructor() {
    super('products_malformed');
  }
}

export class ProductsLoadError extends Error {
  override readonly name = 'ProductsLoadError';
  constructor(readonly status: number) {
    super(`products_load_${String(status)}`);
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const fail = (): never => {
  throw new ProductsParseError();
};
const str = (v: unknown): string => (typeof v === 'string' ? v : fail());
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : fail());
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? (v as unknown[]) : fail());
function oneOf<T extends string | number>(values: readonly T[], v: unknown): T {
  return (values as readonly unknown[]).includes(v) ? (v as T) : fail();
}

export function parseRow(v: unknown): HouseholdProduct {
  if (!isRecord(v) || !isRecord(v.usage)) return fail();
  const key = str(v.key);
  if (!/^(food|name):./.test(key)) fail();
  let custom: HouseholdProduct['custom'] = null;
  if (v.custom !== null) {
    if (!isRecord(v.custom)) fail();
    const c = v.custom as Record<string, unknown>;
    custom = { name: str(c.name), aisle: oneOf<Aisle>(AISLES, c.aisle) };
  }
  const freq = num(v.usage.freq);
  if (freq < 0) fail();
  const lastWeek = v.usage.lastWeek === null ? null : str(v.usage.lastWeek);
  let recurring: Recurring | null = null;
  if (v.recurring !== null) {
    if (!isRecord(v.recurring)) return fail();
    recurring = {
      everyWeeks: oneOf(RECURRING_EVERY, v.recurring.everyWeeks),
      qty: num(v.recurring.qty),
      from: str(v.recurring.from),
    };
  }
  return { key, custom, usage: { freq, lastWeek }, recurring };
}

/** Strict `GET /api/products` parser. Throws `ProductsParseError`. */
export function parseProductList(body: unknown): HouseholdProduct[] {
  if (!isRecord(body)) return fail();
  return arr(body.products).map(parseRow);
}

/** Strict product parser for `POST /api/products`. Throws `ProductsParseError`. */
export function parseProduct(v: unknown): Product {
  if (!isRecord(v)) return fail();
  const key = str(v.key);
  if (!/^(food|name):./.test(key)) fail();
  const packs = v.packs === undefined ? undefined : arr(v.packs).map(num);
  return {
    key,
    name: str(v.name),
    aliases: arr(v.aliases).map(str),
    aisle: oneOf<Aisle>(AISLES, v.aisle),
    unit: oneOf<IngredientUnit>(INGREDIENT_UNITS, v.unit),
    ...(packs ? { packs } : {}),
    source: oneOf(['food', 'reference', 'custom'] as const, v.source),
  };
}

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export function createProductsApi(
  fetchImpl: FetchLike = (url, init) => fetch(url, init),
): ProductsApi {
  return {
    async list() {
      let res: Response;
      try {
        res = await fetchImpl('/api/products', {
          method: 'GET',
          credentials: 'same-origin',
          headers: { accept: 'application/json' },
        });
      } catch {
        throw new ProductsLoadError(0);
      }
      if (res.status !== 200) throw new ProductsLoadError(res.status);
      return parseProductList(await res.json().catch(() => fail()));
    },
    async create(name) {
      let res: Response;
      try {
        res = await fetchImpl('/api/products', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { accept: 'application/json', 'content-type': 'application/json' },
          body: JSON.stringify({ name }),
        });
      } catch {
        return { ok: false, error: 'network' };
      }
      let body: unknown;
      try {
        body = await res.json();
      } catch {
        body = undefined;
      }
      if (res.status === 200 || res.status === 201) {
        try {
          if (!isRecord(body) || typeof body.created !== 'boolean') return fail();
          return { ok: true, product: parseProduct(body.product), created: body.created };
        } catch {
          return { ok: false, error: { status: res.status } };
        }
      }
      const code = isRecord(body) && typeof body.code === 'string' ? body.code : undefined;
      return { ok: false, error: { status: res.status, code } };
    },
    async setRecurring(key, recurring) {
      let res: Response;
      try {
        res = await fetchImpl(`/api/products/${encodeURIComponent(key)}`, {
          method: 'PATCH',
          credentials: 'same-origin',
          headers: { accept: 'application/json', 'content-type': 'application/json' },
          body: JSON.stringify({ recurring }),
        });
      } catch {
        return { ok: false, error: 'network' };
      }
      let body: unknown;
      try {
        body = await res.json();
      } catch {
        body = undefined;
      }
      if (res.status === 200) {
        try {
          return { ok: true, row: parseRow(body) };
        } catch {
          return { ok: false, error: { status: res.status } };
        }
      }
      const code = isRecord(body) && typeof body.code === 'string' ? body.code : undefined;
      return { ok: false, error: { status: res.status, code } };
    },
  };
}
