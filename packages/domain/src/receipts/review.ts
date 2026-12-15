import type { IsoDate } from '../dates';
import type { ItemKey } from '../grocery/types';
import type { ConfidenceLevel } from '../prices/types';
import { validatePricePoint } from '../prices/validate';
import type { IngredientUnit } from '../recipes/types';
import { RECEIPT_BOUNDS } from './bounds';
import { receiptName, type ReceiptMatch } from './match';
import type { ItemFlag, ParsedItem } from './types';

export type RowFlag = ItemFlag | 'duplicate';

/** One line of the review screen. `key` and `unit` are null until a product is chosen. */
export interface ReviewRow {
  readonly ticked: boolean;
  readonly label: string;
  readonly key: ItemKey | null;
  readonly unit: IngredientUnit | null;
  /** In the product's unit; ignored when `loose`. */
  readonly packSize: number | null;
  readonly loose: boolean;
  readonly priceCents: number | null;
  /** The person typed the price. */
  readonly priceEdited: boolean;
  readonly origin: 'pdf' | 'ocr';
  readonly ocrConf: number | null;
  readonly flags: readonly RowFlag[];
}

/** A point for `POST /api/prices/receipt`. */
export interface ReceiptPoint {
  readonly key: ItemKey;
  readonly packSize?: number;
  readonly loose?: boolean;
  readonly label: string;
  readonly priceCents: number;
  readonly confidence: ConfidenceLevel;
}

/** A row starts ticked only when the product is remembered and no flag is set. */
export function defaultTicked(match: ReceiptMatch, flags: readonly RowFlag[]): boolean {
  return match.kind === 'remembered' && flags.length === 0;
}

/** The first row state for an item: only `remembered` fills the product; suggestions wait for "É este". */
export function rowFromItem(
  item: ParsedItem,
  match: ReceiptMatch,
  origin: 'pdf' | 'ocr',
): ReviewRow {
  const remembered = match.kind === 'remembered' ? match : null;
  return {
    ticked: defaultTicked(match, item.flags),
    label: receiptName(item),
    key: remembered?.key ?? null,
    unit: remembered?.unit ?? null,
    packSize: remembered?.packSize ?? null,
    loose: match.loose,
    priceCents: item.unitPriceCents,
    priceEdited: false,
    origin,
    ocrConf: item.ocrConf,
    flags: item.flags,
  };
}

export function receiptConfidence(
  row: Pick<ReviewRow, 'priceEdited' | 'origin' | 'ocrConf' | 'flags'>,
): ConfidenceLevel {
  if (row.priceEdited) return 'high';
  if (row.flags.length > 0) return 'medium';
  if (row.origin === 'pdf') return 'high';
  return row.ocrConf !== null && row.ocrConf >= 80 ? 'high' : 'medium';
}

export interface ReceiptPoints {
  readonly points: readonly ReceiptPoint[];
  /** Row index of each point. */
  readonly rows: readonly number[];
  /** Ticked rows left out because the same product and pack has an earlier row at another price. */
  readonly duplicates: readonly number[];
  /** Ticked, complete rows left out without being a duplicate: invalid, no label, loose count unit or past the cap. */
  readonly skipped: readonly number[];
}

/** The ticked, complete rows as points: same product, pack and price merge; a different price is a duplicate. */
export function toReceiptPoints(
  rows: readonly ReviewRow[],
  _storeId: string,
  observedOn: IsoDate,
): ReceiptPoints {
  const points: ReceiptPoint[] = [];
  const idx: number[] = [];
  const duplicates: number[] = [];
  const skipped: number[] = [];
  const seen = new Map<string, number>();
  rows.forEach((r, i) => {
    if (!r.ticked || r.key === null || r.unit === null || r.priceCents === null) return;
    const confidence = receiptConfidence(r);
    const valid = validatePricePoint(
      {
        priceCents: r.priceCents,
        unit: r.unit,
        loose: r.loose,
        ...(r.loose ? {} : { packSize: r.packSize ?? undefined }),
        observedOn,
        source: 'receipt',
        confidence,
      },
      { today: observedOn, previous: null },
    );
    if (!valid.ok || r.label === '') {
      skipped.push(i);
      return;
    }
    // A loose weight is priced per kg or l, which a count unit cannot carry.
    if (r.loose && r.unit === 'unit') {
      skipped.push(i);
      return;
    }
    const id = [r.key, r.loose ? 'loose' : String(valid.value.packSize), String(r.loose)].join('|');
    const first = seen.get(id);
    if (first !== undefined) {
      if (points[first]?.priceCents !== r.priceCents) duplicates.push(i);
      return;
    }
    if (points.length >= RECEIPT_BOUNDS.maxItems) {
      skipped.push(i);
      return;
    }
    seen.set(id, points.length);
    points.push({
      key: r.key,
      ...(r.loose ? { loose: true } : { packSize: valid.value.packSize }),
      label: r.label,
      priceCents: r.priceCents,
      confidence,
    });
    idx.push(i);
  });
  return { points, rows: idx, duplicates, skipped };
}
