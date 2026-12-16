import type { IsoDate } from '../dates';
import type { ItemKey } from '../grocery/types';
import type { ConfidenceLevel } from '../prices/types';
import { parseEuroCents } from '../prices/display';
import type { UnitPrice } from '../prices/types';
import { loosePackSize, unitPrice } from '../prices/unit-price';
import { priceJump, validatePricePoint } from '../prices/validate';
import type { IngredientUnit } from '../recipes/types';
import { RECEIPT_BOUNDS } from './bounds';
import { receiptName, suggestMatch, type MatchContext, type ReceiptMatch } from './match';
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

/** What the person changed on one line; everything else is derived from the parsed receipt. */
export interface RowEdit {
  readonly ticked?: boolean;
  /** `null` clears a remembered or suggested product. */
  readonly picked?: {
    readonly key: ItemKey;
    readonly name: string;
    readonly unit: IngredientUnit;
    readonly packSize: number | null;
  } | null;
  readonly packText?: string;
  readonly priceText?: string;
  readonly choosing?: boolean;
  readonly confirmed?: boolean;
  /** A 409 `PRICE_JUMP` from the server: the price it differs from. */
  readonly serverJump?: number | null;
}

/** A store product with its current price, as the review needs it. */
export interface CurrentStoreProduct {
  readonly key: ItemKey;
  readonly name: string;
  readonly packSize: number | null;
  readonly loose: boolean;
  readonly price: {
    readonly priceCents: number;
    readonly unitPrice: UnitPrice;
    readonly observedOn: string;
    readonly source: string;
  } | null;
}

/** Everything derived for one receipt line. */
export interface ReviewItemState {
  readonly id: number;
  readonly item: ParsedItem;
  readonly match: ReceiptMatch;
  readonly row: ReviewRow;
  readonly productName: string | null;
  readonly packText: string;
  readonly priceText: string;
  readonly choosing: boolean;
  readonly alreadySaved: boolean;
  /** The price breaks the x3 rule against the store's current price and is not confirmed yet. */
  readonly jump: { readonly previousCents: number | null } | null;
  readonly looseCount: boolean;
  readonly duplicate: boolean;
  readonly priceValid: boolean;
  readonly packValid: boolean;
  readonly complete: boolean;
}

export interface ReviewState {
  readonly items: readonly ReviewItemState[];
  readonly points: ReceiptPoints;
}

export interface ReviewInput {
  readonly items: readonly ParsedItem[];
  readonly origin: 'pdf' | 'ocr';
  readonly match: MatchContext;
  readonly current: readonly CurrentStoreProduct[];
  readonly edits: Readonly<Record<number, RowEdit>>;
  /** The receipt date; points are built for `today` while `dateOk` is false. */
  readonly date: IsoDate;
  readonly dateOk: boolean;
}

const centsText = (c: number) => (c / 100).toFixed(2).replace('.', ',');
const packText = (n: number | null | undefined) => (n == null ? '' : String(n).replace('.', ','));

function packNumber(text: string): number | null {
  const clean = text.trim().replace(',', '.');
  if (!/^\d+(\.\d+)?$/.test(clean)) return null;
  const n = Number(clean);
  return n > 0 ? n : null;
}

/** The review rows of a receipt: edits applied, price jumps, duplicates and completeness decided. */
export function reviewState(input: ReviewInput): ReviewState {
  const { current, edits, date } = input;
  const base = input.items.map((item) => {
    const match = suggestMatch(item, input.match);
    const start = rowFromItem(item, match, input.origin);
    const e = edits[item.line] ?? {};
    const picked = e.picked;
    const remembered = match.kind === 'remembered' ? match : null;
    const key = picked === undefined ? start.key : (picked?.key ?? null);
    const unit = picked === undefined ? start.unit : (picked?.unit ?? null);
    const productName =
      picked === undefined
        ? (current.find((p) => p.key === remembered?.key)?.name ?? null)
        : (picked?.name ?? null);
    const initialPack =
      picked === undefined ? packText(start.packSize) : packText(picked?.packSize);
    const pack = e.packText ?? initialPack;
    const priceText = e.priceText ?? centsText(item.unitPriceCents);
    const loose = start.loose;
    const priceCents = parseEuroCents(priceText);
    const packSize = loose ? null : packNumber(pack);
    const existing = current.find(
      (p) => p.key === key && p.loose === loose && (loose || p.packSize === packSize) && p.price,
    );
    const ep = existing?.price;
    const alreadySaved =
      key !== null &&
      priceCents !== null &&
      ep?.priceCents === priceCents &&
      ep.observedOn === date &&
      ep.source === 'receipt';
    const row: ReviewRow = {
      ...start,
      ticked: e.ticked ?? (picked ? !alreadySaved : start.ticked && !alreadySaved),
      key,
      unit,
      packSize,
      priceCents,
      priceEdited: e.priceText !== undefined,
    };
    return { item, match, e, row, productName, pack, priceText, existing, alreadySaved };
  });
  const points = toReceiptPoints(
    base.map((i) => i.row),
    input.match.storeId,
    input.dateOk ? date : input.match.today,
  );
  const dup = new Set(points.duplicates);
  const skipped = new Set(points.skipped);
  const items = base.map((i, n): ReviewItemState => {
    const { row, e } = i;
    const priceValid = row.priceCents !== null && row.priceCents > 0;
    const packValid = row.loose || row.packSize !== null;
    const looseCount = row.loose && row.unit === 'unit';
    let jump: ReviewItemState['jump'] = null;
    if (e.confirmed !== true) {
      if (e.serverJump !== undefined) jump = { previousCents: e.serverJump };
      else if (
        row.key !== null &&
        row.unit !== null &&
        row.priceCents !== null &&
        packValid &&
        i.existing?.price
      ) {
        const next = unitPrice({
          priceCents: row.priceCents,
          packSize: row.loose ? loosePackSize(row.unit) : (row.packSize ?? 1),
          unit: row.unit,
          loose: row.loose,
        });
        if (priceJump(i.existing.price.unitPrice, next)) {
          jump = { previousCents: i.existing.price.priceCents };
        }
      }
    }
    const duplicate = dup.has(n);
    const complete =
      row.key !== null &&
      priceValid &&
      packValid &&
      !looseCount &&
      !duplicate &&
      !skipped.has(n) &&
      jump === null;
    return {
      id: i.item.line,
      item: i.item,
      match: i.match,
      row,
      productName: i.productName,
      packText: i.pack,
      priceText: i.priceText,
      choosing: e.choosing === true,
      alreadySaved: i.alreadySaved,
      jump,
      looseCount,
      duplicate,
      priceValid,
      packValid,
      complete,
    };
  });
  return { items, points };
}
