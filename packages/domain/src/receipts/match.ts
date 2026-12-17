import type { IsoDate } from '../dates';
import { normaliseName } from '../foods/normalise';
import { suggestProducts, type Product, type ProductIndex } from '../grocery/products';
import type { ItemKey } from '../grocery/types';
import { PRICE_BOUNDS } from '../prices/bounds';
import type { Store } from '../prices/types';
import { loosePackSize } from '../prices/unit-price';
import type { IngredientUnit } from '../recipes/types';
import { RECEIPT_BOUNDS } from './bounds';
import type { ParsedItem } from './types';

/** Generic receipt abbreviations. They only widen the search text; nothing is stored from them. */
export const ABBREVIATIONS: readonly (readonly [RegExp, string])[] = [
  [/\bM\/GORDO\b/gi, 'meio gordo'],
  [/\bMG\b/gi, 'meio gordo'],
  [/\bC\//gi, 'com '],
  [/\bS\//gi, 'sem '],
  [/\bGRAN\b/gi, 'grande'],
  [/\bEMB\b/gi, 'embalagem'],
  [/\bNAT\b/gi, 'natural'],
  [/\bINT\b/gi, 'integral'],
  [/\bIOG\b/gi, 'iogurte'],
  [/\bDET\b/gi, 'detergente'],
];

const AMOUNT =
  /(?<![\p{L}\p{N}.,])-?\d{1,3}(?:[.,]\d{3})*[.,]\d{2}\s?(?:€|eur)?-?(?![\p{L}\p{N}])(?!\s?(?:kg|g|cl|dl|ml|l|un|ud|unid)(?![\p{L}\p{N}]))/giu;
const VAT_PCT = /\b\d{1,2}(?:[.,]\d+)?\s?%/gu;
const VAT_LETTER = /\s\(?([A-F])\)?$/iu;
const LEADING_QTY = /^\d{1,2}\s?[x×]\s+/iu;

/** The receipt text of an item as plain text: no VAT marks, quantities or amounts; at most 80 chars. */
export function receiptName(
  item: Pick<ParsedItem, 'name'> & { readonly vatMark?: string | null },
): string {
  let s = item.name
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ')
    .replace(AMOUNT, ' ')
    .replace(VAT_PCT, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  s = s.replace(LEADING_QTY, '');
  // Only the mark the parser read is a VAT mark; a name may end in a letter ("VITAMINA C").
  const mark = item.vatMark?.replace(/[()\s]/gu, '').toUpperCase() ?? '';
  const m = VAT_LETTER.exec(s);
  if (m && mark !== '' && (m[1] ?? '').toUpperCase() === mark) s = s.slice(0, m.index);
  s = s.replace(/\s+/gu, ' ').trim();
  return s.length <= RECEIPT_BOUNDS.maxNameChars
    ? s
    : s.slice(0, RECEIPT_BOUNDS.maxNameChars).trim();
}

const PACK =
  /(?<![\p{L}\p{N}.,])(?:(\d{1,3})\s?[x×]\s?)?(\d{1,5}(?:[.,]\d{1,3})?)\s?(kg|g|cl|dl|ml|l|un|ud|unid)(?![\p{L}\p{N}])/giu;

const FACTOR: Readonly<Record<string, readonly [IngredientUnit, number]>> = {
  kg: ['g', 1000],
  g: ['g', 1],
  l: ['ml', 1000],
  dl: ['ml', 100],
  cl: ['ml', 10],
  ml: ['ml', 1],
  un: ['unit', 1],
  ud: ['unit', 1],
  unid: ['unit', 1],
};

/**
 * Pack size read from the name (`500G`, `1L`, `6X1L`, `12 UN`) in the product's unit, or null.
 * Never converts across dimensions (ADR-086): `1L` is not a mass.
 */
export function packFromName(name: string, unit: IngredientUnit): number | null {
  for (const m of name.matchAll(PACK)) {
    const f = FACTOR[(m[3] ?? '').toLowerCase()];
    if (f?.[0] !== unit) continue;
    const count = m[1] === undefined ? 1 : Number(m[1]);
    const size = Number((m[2] ?? '').replace(',', '.')) * f[1] * count;
    const range = unit === 'unit' ? PRICE_BOUNDS.pack.unit : PRICE_BOUNDS.pack.mass;
    const rounded = Math.round(size * 1000) / 1000;
    if (!Number.isFinite(rounded) || rounded < range.min || rounded > range.max) continue;
    if (unit === 'unit' && !Number.isInteger(rounded)) continue;
    return rounded;
  }
  return null;
}

/** A store product of the household, as the review needs it. */
export interface ReceiptStoreProduct {
  readonly storeId: string;
  readonly key: ItemKey;
  readonly unit: IngredientUnit;
  readonly packSize: number;
  readonly loose: boolean;
  readonly archived: boolean;
  readonly label: string | null;
}

export interface Suggestion {
  readonly key: ItemKey;
  readonly name: string;
  readonly unit: IngredientUnit;
  /** From the receipt name, in the product's unit; null when the name has none. */
  readonly packSize: number | null;
}

export type ReceiptMatch =
  | {
      readonly kind: 'remembered';
      readonly key: ItemKey;
      readonly unit: IngredientUnit;
      readonly packSize: number;
      readonly loose: boolean;
    }
  | {
      readonly kind: 'suggested';
      readonly loose: boolean;
      readonly suggestions: readonly Suggestion[];
    }
  | { readonly kind: 'none'; readonly loose: boolean };

export interface MatchContext {
  readonly index: ProductIndex;
  /** The household's store products; only live ones of `storeId` can be remembered. */
  readonly storeProducts: readonly ReceiptStoreProduct[];
  readonly storeId: string;
  readonly today: IsoDate;
}

const SUGGESTIONS = 3;

function widen(name: string): string {
  let s = name;
  for (const [re, to] of ABBREVIATIONS) s = s.replace(re, to);
  return s;
}

const stripPack = (s: string): string => s.replace(PACK, ' ').replace(/\s+/gu, ' ').trim();

/** Queries from the most to the least specific: widened, as written, then shorter word prefixes. */
function queries(name: string): string[] {
  const out: string[] = [];
  const add = (q: string) => {
    const n = normaliseName(q);
    if (n !== '' && !out.includes(n)) out.push(n);
  };
  const widened = stripPack(widen(name));
  add(widened);
  add(stripPack(name));
  const words = normaliseName(widened).split(' ');
  for (let n = words.length - 1; n >= 1; n--) add(words.slice(0, n).join(' '));
  return out;
}

export function suggestMatch(item: ParsedItem, ctx: MatchContext): ReceiptMatch {
  const name = receiptName(item);
  const loose = item.weightG !== null;
  const norm = normaliseName(name);
  if (norm === '') return { kind: 'none', loose };
  const live = ctx.storeProducts
    .filter((p) => p.storeId === ctx.storeId && !p.archived && p.label !== null)
    .filter((p) => normaliseName(p.label ?? '') === norm)
    .sort((a, b) => cmp(a.key, b.key) || a.packSize - b.packSize);
  // Only the same mode: a per-kg price must never meet a fixed pack, or the reverse.
  const hit = live.find((p) => p.loose === loose);
  if (hit !== undefined) {
    return {
      kind: 'remembered',
      key: hit.key,
      unit: hit.unit,
      packSize: hit.loose ? loosePackSize(hit.unit) : hit.packSize,
      loose: hit.loose,
    };
  }
  const found: Product[] = [];
  for (const q of queries(name)) {
    for (const p of suggestProducts(ctx.index, q, ctx.today, { limit: SUGGESTIONS })) {
      if (!found.some((f) => f.key === p.key)) found.push(p);
      if (found.length >= SUGGESTIONS) break;
    }
    if (found.length >= SUGGESTIONS) break;
  }
  if (found.length === 0) return { kind: 'none', loose };
  return {
    kind: 'suggested',
    loose,
    suggestions: found.map((p) => ({
      key: p.key,
      name: p.name,
      unit: p.unit,
      packSize: loose ? null : packFromName(name, p.unit),
    })),
  };
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The single store whose name is a whole-word match in the header, else null. */
export function guessStore(header: readonly string[], stores: readonly Store[]): Store | null {
  const text = ` ${normaliseName(header.join(' '))} `;
  const hits = stores.filter((s) => {
    const n = normaliseName(s.name);
    return n !== '' && text.includes(` ${n} `);
  });
  return hits.length === 1 ? (hits[0] ?? null) : null;
}
