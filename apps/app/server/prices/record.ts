/**
 * The one write path for price points (spec 060c): the app now, receipts (062) and the `prices` MCP
 * tool (063) later. It resolves or creates the store product, validates each point with the domain
 * (`validatePricePoint`) against the server's 041 product index and the current effective price, and
 * inserts everything in one transaction (all or nothing). Household logistics only: no person id.
 */
import {
  effectivePrice,
  type ConfidenceLevel,
  type IngredientUnit,
  type IsoDate,
  isPlainText,
  type PricePoint,
  type PriceSource,
  PRICE_BOUNDS,
  referenceUnitPrice,
  unitPrice,
  validatePricePoint,
  type UnitPrice,
  type Freshness,
  type StoreProduct,
  loosePackSize,
} from '@prato/domain';
import { retryOnUnique } from '../db/errors.ts';
import type { PROD_REGISTRY, Row, ScopedDb } from '../db/scoped.ts';
import { indexOf, loadRows } from '../products/usage.ts';

export type StoreProductRow = Row<(typeof PROD_REGISTRY)['shared']['store_product']>;
export type PricePointRow = Row<(typeof PROD_REGISTRY)['shared']['price_point']>;

export type PriceDb = Pick<ScopedDb, 'shared'> & {
  transaction<T>(fn: (tx: Pick<ScopedDb, 'shared'>) => Promise<T>): Promise<T>;
};

export interface PriceSummary {
  pointId: string;
  priceCents: number;
  unitPrice: UnitPrice;
  observedOn: IsoDate;
  source: PriceSource;
  confidence: ConfidenceLevel;
  freshness: Freshness;
  promo: { priceCents: number; until: IsoDate; minPacks: number } | null;
}

export interface PriceInput {
  storeId: string;
  key: string;
  packSize?: number;
  loose?: boolean;
  label?: string | null;
  priceCents: number;
  observedOn?: string;
  promoUntil?: string | null;
  promoMinPacks?: number | null;
  confidence?: ConfidenceLevel;
  /** Accept a jump of more than ×3 from the current regular price. */
  confirm?: boolean;
}

export interface RecordInput {
  source: PriceSource;
  today: IsoDate;
  points: readonly PriceInput[];
  /**
   * Model-provided points (spec 063, AC8): a failing point is skipped and reported instead of
   * aborting; an identical resend is a `dup`; the jump is also checked against the household's
   * reference unit price; a promo needs a current regular price for its pack.
   */
  untrusted?: boolean;
}

/** A point `untrusted` mode left out. */
export interface SkippedPoint {
  /** Index in `points`. */
  index: number;
  code: 'invalid' | 'priceJump' | 'limit' | 'noRegular' | 'dup' | 'unknownStore' | 'unknownProduct';
  issues?: { code: string; path: string }[];
  /** `priceJump`: the reference and the new unit price, cents per kg, l or unit. */
  ref?: UnitPrice | null;
  next?: UnitPrice;
}

export interface RecordIssue {
  code: string;
  path: string;
  index: number;
}

export type RecordResult =
  | {
      ok: true;
      results: {
        storeProductId: string;
        pointId: string;
        summary: PriceSummary | null;
        /** The label this point wrote (receipt source, label was empty before); else null. */
        filledLabel: string | null;
      }[];
      /** Only `untrusted` mode skips points; empty otherwise. */
      skipped: SkippedPoint[];
    }
  | { ok: false; code: 'INVALID_BODY'; issues: RecordIssue[] }
  | { ok: false; code: 'STORE_NOT_FOUND' | 'PRODUCT_NOT_FOUND' | 'STORE_PRODUCT_LIMIT' }
  | { ok: false; code: 'PRICE_JUMP'; previous: PriceSummary | null; index: number };

export function toPricePoint(r: PricePointRow): PricePoint {
  return {
    id: r.id,
    storeProductId: r.storeProductId,
    priceCents: r.priceCents,
    observedOn: r.observedOn,
    source: r.source as PriceSource,
    confidence: r.confidence as ConfidenceLevel,
    promoUntil: r.promoUntil,
    promoMinPacks: r.promoMinPacks,
  };
}

/** The effective regular price of one store product as a response summary, or null. */
export function summarise(
  sp: Pick<StoreProductRow, 'unit' | 'packSize' | 'loose'>,
  points: readonly PricePoint[],
  today: IsoDate,
): PriceSummary | null {
  const e = effectivePrice(points, today);
  if (!e) return null;
  return {
    pointId: e.point.id,
    priceCents: e.point.priceCents,
    unitPrice: unitPrice({
      priceCents: e.point.priceCents,
      packSize: sp.packSize,
      unit: sp.unit as IngredientUnit,
      loose: sp.loose,
    }),
    observedOn: e.point.observedOn,
    source: e.point.source,
    confidence: e.confidence,
    freshness: e.freshness,
    promo:
      e.promo?.promoUntil != null && e.promo.promoMinPacks !== null
        ? {
            priceCents: e.promo.priceCents,
            until: e.promo.promoUntil,
            minPacks: e.promo.promoMinPacks,
          }
        : null,
  };
}

/** Thrown inside the transaction to roll everything back; carries the failure result. */
class Abort extends Error {
  constructor(readonly result: Exclude<RecordResult, { ok: true }>) {
    super(result.code);
  }
}

const LABEL_MAX = 80;

/** NFC, trim, collapse spaces; null for blank; undefined when not one line of plain text. */
function cleanLabel(raw: string | null | undefined): string | null | undefined {
  if (raw === undefined || raw === null) return null;
  const nfc = raw.normalize('NFC').trim();
  if (!isPlainText(nfc)) return undefined;
  const label = nfc.replace(/\s+/g, ' ');
  if (Array.from(label).length > LABEL_MAX) return undefined;
  return label === '' ? null : label;
}

const sameSize = (a: number, b: number) => Math.fround(a) === Math.fround(b);

async function run(sdb: PriceDb, input: RecordInput): Promise<RecordResult> {
  if (input.points.length === 0 || input.points.length > PRICE_BOUNDS.pointsPerCallMax) {
    return {
      ok: false,
      code: 'INVALID_BODY',
      issues: [{ code: 'badCount', path: 'points', index: 0 }],
    };
  }
  try {
    return await sdb.transaction(async (tx) => {
      const index = indexOf(await loadRows(tx));
      const stores = await tx.shared.select('store', { where: (t, o) => o.isNull(t.archivedAt) });
      const liveStores = new Set(stores.map((s) => s.id));
      const sps = await tx.shared.select('store_product', {});
      let liveCount = sps.filter((s) => s.archivedAt === null).length;
      const results: Extract<RecordResult, { ok: true }>['results'] = [];
      const skipped: SkippedPoint[] = [];
      const untrusted = input.untrusted === true;
      let allLoaded = false;
      const pointsOf = new Map<string, PricePoint[]>();
      const load = async (spId: string): Promise<PricePoint[]> => {
        const have = pointsOf.get(spId);
        if (have) return have;
        const rows = await tx.shared.select('price_point', {
          where: (t, o) => o.eq(t.storeProductId, spId),
        });
        const pts = rows.map(toPricePoint);
        pointsOf.set(spId, pts);
        return pts;
      };

      /** Every live store product's points, for the reference price (untrusted mode only). */
      const loadAll = async (): Promise<void> => {
        if (allLoaded) return;
        allLoaded = true;
        const rows = await tx.shared.select('price_point', {});
        const fresh = new Map<string, PricePoint[]>();
        for (const r of rows) {
          if (pointsOf.has(r.storeProductId)) continue;
          const l = fresh.get(r.storeProductId) ?? [];
          l.push(toPricePoint(r));
          fresh.set(r.storeProductId, l);
        }
        for (const [id, l] of fresh) pointsOf.set(id, l);
        for (const sp of sps) if (!pointsOf.has(sp.id)) pointsOf.set(sp.id, []);
      };

      for (const [i, p] of input.points.entries()) {
        const skip = (s: Omit<SkippedPoint, 'index'>): void => {
          skipped.push({ index: i, ...s });
        };
        const label = cleanLabel(p.label);
        if (label === undefined) {
          throw new Abort({
            ok: false,
            code: 'INVALID_BODY',
            issues: [{ code: 'badLabel', path: 'label', index: i }],
          });
        }
        if (!liveStores.has(p.storeId)) {
          if (untrusted) {
            skip({ code: 'unknownStore' });
            continue;
          }
          throw new Abort({ ok: false, code: 'STORE_NOT_FOUND' });
        }
        const product = index.products.get(p.key);
        if (!product) {
          if (untrusted) {
            skip({ code: 'unknownProduct' });
            continue;
          }
          throw new Abort({ ok: false, code: 'PRODUCT_NOT_FOUND' });
        }
        const unit = product.unit;
        const loose = p.loose === true;
        const packSize = loose ? loosePackSize(unit) : p.packSize;
        const existing = sps.find(
          (s) =>
            s.storeId === p.storeId &&
            s.itemKey === p.key &&
            s.unit === unit &&
            s.loose === loose &&
            typeof packSize === 'number' &&
            sameSize(s.packSize, packSize),
        );
        const previousPts = existing ? await load(existing.id) : [];
        const prevEff = effectivePrice(previousPts, input.today);
        let previous =
          existing && prevEff
            ? unitPrice({
                priceCents: prevEff.point.priceCents,
                packSize: existing.packSize,
                unit,
                loose,
              })
            : null;
        if (untrusted && previous === null) {
          // No price for this very pack: compare with what the household pays elsewhere.
          await loadAll();
          const live: StoreProduct[] = sps
            .filter((s) => s.archivedAt === null)
            .map((s) => ({
              id: s.id,
              key: s.itemKey,
              unit: s.unit as IngredientUnit,
              packSize: s.packSize,
              loose: s.loose,
              archived: false,
            }));
          previous = referenceUnitPrice({
            key: p.key,
            unit,
            storeProducts: live,
            points: [...pointsOf.values()].flat(),
            today: input.today,
          });
        }
        const v = validatePricePoint(
          {
            priceCents: p.priceCents,
            packSize,
            unit,
            loose,
            observedOn: p.observedOn ?? input.today,
            source: input.source,
            ...(p.confidence === undefined ? {} : { confidence: p.confidence }),
            promoUntil: p.promoUntil ?? undefined,
            promoMinPacks: p.promoMinPacks ?? undefined,
          },
          { today: input.today, previous },
        );
        if (!v.ok) {
          if (untrusted) {
            skip({
              code: 'invalid',
              issues: (v.issues ?? []).map((x) => ({ code: x.code, path: x.path })),
            });
            continue;
          }
          throw new Abort({
            ok: false,
            code: 'INVALID_BODY',
            issues: (v.issues ?? []).map((x) => ({ code: x.code, path: x.path, index: i })),
          });
        }
        const pt = v.value;
        if (untrusted) {
          const same = previousPts.some(
            (q) =>
              q.priceCents === pt.priceCents &&
              q.observedOn === pt.observedOn &&
              q.source === pt.source &&
              q.promoUntil === pt.promoUntil &&
              q.promoMinPacks === pt.promoMinPacks,
          );
          if (same) {
            skip({ code: 'dup' });
            continue;
          }
          if (pt.promoUntil !== null && !prevEff) {
            skip({ code: 'noRegular' });
            continue;
          }
          if (pt.jump && p.confirm !== true) {
            skip({ code: 'priceJump', ref: previous, next: pt.unitPrice });
            continue;
          }
        }
        if (pt.jump && p.confirm !== true) {
          throw new Abort({
            ok: false,
            code: 'PRICE_JUMP',
            previous: existing ? summarise(existing, previousPts, input.today) : null,
            index: i,
          });
        }

        let sp: StoreProductRow | undefined = existing;
        let filledLabel: string | null = null;
        if (sp?.archivedAt != null) {
          if (liveCount >= PRICE_BOUNDS.storeProductsMax) {
            if (untrusted) {
              skip({ code: 'limit' });
              continue;
            }
            throw new Abort({ ok: false, code: 'STORE_PRODUCT_LIMIT' });
          }
          const [row] = await tx.shared.update('store_product', { archivedAt: null }, (t, o) =>
            o.eq(t.id, (existing as StoreProductRow).id),
          );
          if (!row) throw new Error('restore_failed');
          liveCount += 1;
          sp = row;
          sps[sps.indexOf(existing as StoreProductRow)] = row;
        } else if (!sp) {
          if (liveCount >= PRICE_BOUNDS.storeProductsMax) {
            if (untrusted) {
              skip({ code: 'limit' });
              continue;
            }
            throw new Abort({ ok: false, code: 'STORE_PRODUCT_LIMIT' });
          }
          const [row] = await tx.shared.insert('store_product', {
            storeId: p.storeId,
            itemKey: p.key,
            unit,
            packSize: pt.packSize,
            loose: pt.loose,
            label,
          });
          if (!row) throw new Error('insert_failed');
          liveCount += 1;
          sp = row;
          sps.push(row);
          if (input.source === 'receipt') filledLabel = label;
        }
        if (input.source === 'receipt' && label !== null && sp.label === null) {
          const spId = sp.id;
          // A receipt names an unnamed store product; an existing label is never overwritten.
          const [named] = await tx.shared.update('store_product', { label }, (t, o) =>
            o.eq(t.id, spId),
          );
          if (!named) throw new Error('label_failed');
          sps[sps.indexOf(sp)] = named;
          sp = named;
          filledLabel = label;
        }
        const [pr] = await tx.shared.insert('price_point', {
          storeProductId: sp.id,
          priceCents: pt.priceCents,
          observedOn: pt.observedOn,
          source: pt.source,
          confidence: pt.confidence,
          promoUntil: pt.promoUntil,
          promoMinPacks: pt.promoMinPacks,
        });
        if (!pr) throw new Error('insert_failed');
        const list = pointsOf.get(sp.id) ?? [];
        list.push(toPricePoint(pr));
        pointsOf.set(sp.id, list);
        results.push({ storeProductId: sp.id, pointId: pr.id, summary: null, filledLabel });
      }
      for (const r of results) {
        const sp = sps.find((s) => s.id === r.storeProductId);
        if (sp) r.summary = summarise(sp, pointsOf.get(sp.id) ?? [], input.today);
      }
      return { ok: true as const, results, skipped };
    });
  } catch (err) {
    if (err instanceof Abort) return err.result;
    throw err;
  }
}

export function recordPrices(sdb: PriceDb, input: RecordInput): Promise<RecordResult> {
  // One retry: a parallel insert of the same store product wins the unique key, then this call finds it.
  return retryOnUnique(() => run(sdb, input));
}
