import { PRICE_BOUNDS } from '../prices/bounds';
import { addDays, isIsoDate, type IsoDate } from '../dates';
import { readItemShape, readLine, type LineInfo } from './classify';
import { RECEIPT_BOUNDS } from './bounds';
import type { ItemFlag, ParsedItem, ParsedReceipt, ReceiptLine } from './types';

const DATE_RE =
  /(?<![\d.,/-])(?:(\d{4})-(\d{2})-(\d{2})|(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2}))(?![\d])/g;

/** The first valid `dd-mm-yyyy`, `dd/mm/yyyy`, `dd.mm.yyyy`, `yyyy-mm-dd` or `dd-mm-yy` within the last 730 days. */
export function findReceiptDate(
  lines: readonly { readonly text: string }[],
  today: IsoDate,
): IsoDate | null {
  const oldest = addDays(today, -RECEIPT_BOUNDS.maxAgeDays);
  for (const line of lines.slice(0, RECEIPT_BOUNDS.maxLines)) {
    for (const m of line.text.slice(0, RECEIPT_BOUNDS.maxLineChars).matchAll(DATE_RE)) {
      let y: string;
      let mo: string;
      let d: string;
      if (m[1] !== undefined) {
        [y, mo, d] = [m[1], m[2] ?? '', m[3] ?? ''];
      } else {
        const yy = m[6] ?? '';
        [y, mo, d] = [yy.length === 2 ? `20${yy}` : yy, m[5] ?? '', m[4] ?? ''];
      }
      const iso = `${y}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}`;
      if (isIsoDate(iso) && iso >= oldest && iso <= today) return iso;
    }
  }
  return null;
}

interface Draft {
  line: number;
  name: string;
  qty: number;
  weightG: number | null;
  unit: number;
  total: number;
  vat: string | null;
  discount: number;
  conf: number | null;
  repaired: boolean;
  /** A leading number kept in the name might be a quantity. */
  weak: boolean;
  check: boolean;
  bound: boolean;
}

const min = (a: number | null, b: number | undefined): number | null =>
  b === undefined ? a : a === null ? b : Math.min(a, b);

const clip = (s: string): string =>
  s
    .replace(/[\p{C}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, RECEIPT_BOUNDS.maxNameChars);

function itemFrom(index: number, info: LineInfo, conf: number | undefined): Draft | null {
  const shape = readItemShape(info.tokens, info.amounts);
  if (!shape) return null;
  const qty = shape.qty ?? 1;
  const tol = RECEIPT_BOUNDS.checkToleranceCents;
  const unit = shape.unitCents ?? (qty > 1 ? Math.round(shape.totalCents / qty) : shape.totalCents);
  return {
    line: index,
    name: clip(shape.name),
    qty,
    weightG: null,
    unit,
    total: shape.totalCents,
    vat: shape.vat,
    discount: 0,
    conf: conf ?? null,
    repaired: shape.repaired,
    weak: shape.uncertain,
    // Only a unit price read from the line can disagree with the total; a derived one is rounded.
    check: shape.unitCents !== null && Math.abs(qty * unit - shape.totalCents) > tol,
    bound: shape.qty !== null,
  };
}

function nameOnly(info: LineInfo | undefined): boolean {
  return (
    info?.cls === 'unknown' &&
    info.amounts.every((a) => a === null) &&
    /\p{L}/u.test(info.tokens.join(' '))
  );
}

function outOfBounds(d: Draft): boolean {
  const unitMax =
    d.weightG !== null ? PRICE_BOUNDS.maxUnitPriceCents.mass : PRICE_BOUNDS.priceCents.max;
  const ok = (c: number, max: number): boolean => c >= PRICE_BOUNDS.priceCents.min && c <= max;
  return !ok(d.total, PRICE_BOUNDS.priceCents.max) || !ok(d.unit, unitMax);
}

/**
 * Reads the items, date and total of a receipt from its lines (PDF text or OCR). Items are read only
 * before the first `total` line. Never throws.
 */
export function parseReceipt(lines: readonly ReceiptLine[], today: IsoDate): ParsedReceipt {
  const src = lines.slice(0, RECEIPT_BOUNDS.maxLines).map((l) => ({
    text: l.text.slice(0, RECEIPT_BOUNDS.maxLineChars),
    conf: l.conf,
  }));
  const infos = src.map((l) => readLine(l.text));
  let end = infos.findIndex((i) => i.cls === 'total');
  let totalCents: number | null = null;
  if (end >= 0) {
    const amts = (infos[end]?.amounts ?? []).filter((a) => a !== null);
    const lastAmt = amts[amts.length - 1];
    totalCents = lastAmt ? Math.abs(lastAmt.value) : null;
  } else end = infos.length;

  const drafts: Draft[] = [];
  const consumed = new Set<number>();
  let receiptDiscount = 0;
  let unparsed = 0;
  let prev: Draft | null = null;

  const bindTarget = (
    j: number,
    product: number,
    total: number | null,
    after: boolean,
    tol = 0,
  ): Draft | null => {
    const info = infos[j];
    if (j < 0 || j >= end || consumed.has(j) || !info) return null;
    if (info.cls === 'item') {
      if (!after) return null;
      const d = itemFrom(j, info, src[j]?.conf);
      if (!d || d.bound) return null;
      const hit = (v: number): boolean => Math.abs(d.total - v) <= tol;
      return hit(total ?? product) || hit(product) ? d : null;
    }
    if (nameOnly(info)) {
      const name = clip(info.tokens.join(' '));
      return {
        line: j,
        name,
        qty: 1,
        weightG: null,
        unit: product,
        total: total ?? product,
        vat: null,
        discount: 0,
        conf: src[j]?.conf ?? null,
        repaired: false,
        weak: false,
        check: false,
        bound: false,
      };
    }
    return null;
  };

  for (let i = 0; i < end; i += 1) {
    if (consumed.has(i)) continue;
    const info = infos[i];
    if (!info) continue;
    const conf = src[i]?.conf;
    if (info.cls === 'item') {
      const d = itemFrom(i, info, conf);
      if (d) {
        drafts.push(d);
        prev = d;
      } else {
        unparsed += 1;
        prev = null;
      }
    } else if (info.cls === 'multi' || info.cls === 'weight') {
      const m = info.multi;
      const w = info.weight;
      const product = m
        ? m.qty * m.unitCents
        : Math.round(((w?.weightG ?? 0) * (w?.perKgCents ?? 0)) / 1000);
      const lineTotal = (m ?? w)?.totalCents ?? null;
      let target: Draft | null = null;
      let fresh = false;
      let ambiguous = false;
      // A weight is rounded by the till: kg x price/kg may be a cent off the item total.
      const tol = w ? RECEIPT_BOUNDS.checkToleranceCents : 0;
      const hit = (v: number, to: number): boolean => Math.abs(v - to) <= tol;
      if (
        prev &&
        !prev.bound &&
        (hit(prev.total, lineTotal ?? product) || hit(prev.total, product))
      ) {
        target = prev;
        // The next line could be the owner as well: the bind is a guess, so ask for review.
        ambiguous = bindTarget(i + 1, product, lineTotal, true, tol) !== null;
      }
      if (!target) {
        const before = bindTarget(i - 1, product, lineTotal, false, tol);
        if (before) {
          target = before;
          fresh = true;
        }
      }
      if (!target) {
        const after = bindTarget(i + 1, product, lineTotal, true, tol);
        if (after) {
          target = after;
          fresh = true;
          consumed.add(i + 1);
        }
      }
      if (!target) {
        // A weight that fits no item: the item before it is not a unit-priced product, so flag it.
        if (w && prev && !prev.bound) prev.check = true;
        unparsed += 1;
        prev = null;
        continue;
      }
      if (m) {
        target.qty = m.qty;
        target.unit = m.unitCents;
        target.vat = target.vat ?? m.vat;
        target.repaired ||= m.repaired;
      } else if (w) {
        target.qty = 1;
        target.weightG = w.weightG;
        target.unit = w.perKgCents;
        target.vat = target.vat ?? w.vat;
        target.repaired ||= w.repaired;
      }
      target.bound = true;
      target.conf = min(target.conf, conf);
      if (fresh) drafts.push(target);
      if (target.weightG !== null) {
        target.check =
          Math.abs(Math.round((target.weightG * target.unit) / 1000) - target.total) >
          RECEIPT_BOUNDS.checkToleranceCents;
      } else {
        target.check =
          Math.abs(target.qty * target.unit - target.total) > RECEIPT_BOUNDS.checkToleranceCents;
      }
      if (ambiguous) target.check = true;
      prev = target;
    } else if (info.cls === 'discount') {
      const amt = [...info.amounts].reverse().find((a) => a !== null);
      const value = amt ? Math.abs(amt.value) : 0;
      if (prev) prev.discount = Math.min(prev.total, prev.discount + value);
      else receiptDiscount += value;
    } else if (info.cls === 'unknown') {
      if (info.amounts.some((a) => a !== null)) unparsed += 1;
      prev = null;
    } else {
      prev = null;
    }
  }

  const kept = drafts.slice(0, RECEIPT_BOUNDS.maxItems);
  unparsed += drafts.length - kept.length;
  const items: ParsedItem[] = kept.map((d) => {
    const flags: ItemFlag[] = [];
    if (d.check) flags.push('checkLine');
    if (d.repaired || d.weak || (d.conf !== null && d.conf < RECEIPT_BOUNDS.lowConf))
      flags.push('lowConf');
    if (outOfBounds(d)) flags.push('outOfBounds');
    return {
      line: d.line,
      name: d.name,
      qty: d.qty,
      weightG: d.weightG,
      unitPriceCents: d.unit,
      totalCents: d.total,
      discountCents: Math.min(d.discount, Math.max(d.total, 0)),
      vatMark: d.vat,
      ocrConf: d.conf,
      flags,
    };
  });
  const sumCents = items.reduce((s, i) => s + i.totalCents - i.discountCents, 0) - receiptDiscount;
  return {
    items,
    date: findReceiptDate(src, today),
    totalCents,
    sumCents,
    sumMatches: totalCents !== null && sumCents === totalCents,
    unparsed,
    header: src.slice(0, RECEIPT_BOUNDS.headerLines).map((l) => l.text),
  };
}
