import { addDays, daysBetween, isIsoDate, type IsoDate } from '../dates';
import type { Issue, Result } from '../result';
import { PRICE_BOUNDS } from './bounds';
import {
  CONFIDENCE_LEVELS,
  PRICE_SOURCES,
  type ConfidenceLevel,
  type PriceSource,
  type UnitPrice,
} from './types';
import { loosePackSize, unitPrice } from './unit-price';
import { INGREDIENT_UNITS, type IngredientUnit } from '../recipes/types';

export type PriceIssueCode =
  | 'badPrice'
  | 'badPack'
  | 'badUnitPrice'
  | 'badDate'
  | 'futureDate'
  | 'tooOld'
  | 'badPromo'
  | 'badSource'
  | 'badConfidence';

/** Highest confidence a source may claim, and the default when none is given. */
export const SOURCE_CAPS: Readonly<
  Record<PriceSource, { readonly cap: ConfidenceLevel; readonly default: ConfidenceLevel }>
> = {
  manual: { cap: 'high', default: 'high' },
  receipt: { cap: 'high', default: 'high' },
  claude: { cap: 'medium', default: 'medium' },
  web: { cap: 'medium', default: 'low' },
};

const RANK: Readonly<Record<ConfidenceLevel, number>> = { high: 2, medium: 1, low: 0 };

export interface ValidPricePoint {
  readonly priceCents: number;
  readonly packSize: number;
  readonly unit: IngredientUnit;
  readonly loose: boolean;
  readonly observedOn: IsoDate;
  readonly source: PriceSource;
  readonly confidence: ConfidenceLevel;
  readonly promoUntil: IsoDate | null;
  readonly promoMinPacks: number | null;
  readonly unitPrice: UnitPrice;
  /** Unit price is more than ×3 off `previous`: ask the person to confirm. */
  readonly jump: boolean;
}

export interface ValidateOptions {
  readonly today: IsoDate;
  /** Unit price of the current effective regular price of the same store product, if any. */
  readonly previous: UnitPrice | null;
}

/** A new unit price more than ×3 above or below the previous one (same dimension only). */
export function priceJump(previous: UnitPrice | null, next: UnitPrice): boolean {
  if (previous?.per !== next.per) return false;
  const f = PRICE_BOUNDS.jumpFactor;
  return next.cents > previous.cents * f || next.cents * f < previous.cents;
}

function isIn<T extends string>(list: readonly T[], v: unknown): v is T {
  return typeof v === 'string' && (list as readonly string[]).includes(v);
}

function isInt(v: unknown, min: number, max: number): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
}

/** Total: any input yields a `Result`, never a throw. */
export function validatePricePoint(
  input: unknown,
  opts: ValidateOptions,
): Result<ValidPricePoint, 'invalid', PriceIssueCode> {
  const o: Record<string, unknown> =
    typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {};
  const issues: Issue<PriceIssueCode>[] = [];
  const bad = (code: PriceIssueCode, path: string) => issues.push({ code, path });

  const priceOk = isInt(o.priceCents, PRICE_BOUNDS.priceCents.min, PRICE_BOUNDS.priceCents.max);
  if (!priceOk) bad('badPrice', 'priceCents');

  const unit = isIn(INGREDIENT_UNITS, o.unit) ? o.unit : null;
  const loose = o.loose === undefined ? false : o.loose;
  let packSize = 0;
  let packOk = false;
  if (unit === null || typeof loose !== 'boolean') {
    bad('badPack', unit === null ? 'unit' : 'loose');
  } else if (loose) {
    packSize = loosePackSize(unit);
    packOk = o.packSize === undefined || o.packSize === packSize;
    if (!packOk) bad('badPack', 'packSize');
  } else {
    const r = unit === 'unit' ? PRICE_BOUNDS.pack.unit : PRICE_BOUNDS.pack.mass;
    const ok =
      typeof o.packSize === 'number' &&
      Number.isFinite(o.packSize) &&
      o.packSize >= r.min &&
      o.packSize <= r.max &&
      (unit !== 'unit' || Number.isInteger(o.packSize));
    if (ok) {
      packSize = o.packSize as number;
      packOk = true;
    } else bad('badPack', 'packSize');
  }

  let up: UnitPrice | null = null;
  if (priceOk && packOk && unit !== null && typeof loose === 'boolean') {
    up = unitPrice({ priceCents: o.priceCents as number, packSize, unit, loose });
    const max =
      up.per === 'unit' ? PRICE_BOUNDS.maxUnitPriceCents.unit : PRICE_BOUNDS.maxUnitPriceCents.mass;
    if (up.cents > max) bad('badUnitPrice', 'priceCents');
  }

  let observedOn: IsoDate | null = null;
  if (!isIsoDate(o.observedOn)) bad('badDate', 'observedOn');
  else if (o.observedOn > opts.today) bad('futureDate', 'observedOn');
  else if (daysBetween(o.observedOn, opts.today) > PRICE_BOUNDS.maxRecordAgeDays)
    bad('tooOld', 'observedOn');
  else observedOn = o.observedOn;

  const source = isIn(PRICE_SOURCES, o.source) ? o.source : null;
  if (source === null) bad('badSource', 'source');

  let confidence: ConfidenceLevel | null = null;
  if (source !== null) {
    const caps = SOURCE_CAPS[source];
    if (o.confidence === undefined || o.confidence === null) confidence = caps.default;
    else if (isIn(CONFIDENCE_LEVELS, o.confidence) && RANK[o.confidence] <= RANK[caps.cap])
      confidence = o.confidence;
    else bad('badConfidence', 'confidence');
  } else if (o.confidence !== undefined && !isIn(CONFIDENCE_LEVELS, o.confidence)) {
    bad('badConfidence', 'confidence');
  }

  const hasUntil = o.promoUntil !== undefined && o.promoUntil !== null;
  const hasMin = o.promoMinPacks !== undefined && o.promoMinPacks !== null;
  let promoUntil: IsoDate | null = null;
  let promoMinPacks: number | null = null;
  if (hasUntil || hasMin) {
    const { min, max } = PRICE_BOUNDS.promoMinPacks;
    const untilOk =
      hasUntil &&
      isIsoDate(o.promoUntil) &&
      (observedOn === null ||
        (o.promoUntil >= observedOn &&
          o.promoUntil <= addDays(observedOn, PRICE_BOUNDS.promoMaxDays)));
    const minOk = hasMin && isInt(o.promoMinPacks, min, max);
    if (!untilOk) bad('badPromo', 'promoUntil');
    if (!minOk) bad('badPromo', 'promoMinPacks');
    if (untilOk && minOk) {
      promoUntil = o.promoUntil as IsoDate;
      promoMinPacks = o.promoMinPacks as number;
    }
  }

  if (issues.length > 0 || up === null || unit === null || observedOn === null) {
    return { ok: false, error: 'invalid', issues };
  }
  if (source === null || confidence === null) return { ok: false, error: 'invalid', issues };
  return {
    ok: true,
    value: {
      priceCents: o.priceCents as number,
      packSize,
      unit,
      loose: loose as boolean,
      observedOn,
      source,
      confidence,
      promoUntil,
      promoMinPacks,
      unitPrice: up,
      jump: priceJump(opts.previous, up),
    },
  };
}
