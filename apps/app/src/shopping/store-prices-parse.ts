/** Strict parsers for the store prices responses (060c). Lazy: only the prices screen needs them. */
import {
  StoresLoadError,
  isRecord,
  parseStore,
  type PriceSummary,
  type StorePrices,
} from './stores-api';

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
