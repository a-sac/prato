import { parseAmount, tokensOf, type ParsedAmount } from './amount';
import { RECEIPT_BOUNDS } from './bounds';
import type { LineClass } from './types';

/** Lower case, accents removed. */
export function fold(s: string): string {
  return s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

const word = (list: readonly string[]): RegExp =>
  new RegExp(`(?<![a-z0-9])(?:${list.join('|')})(?![a-z0-9])`);

/** Generic pt-PT keyword tables (folded: no accents, lower case). No chain names. */
export const KEYWORDS = {
  total: ['total a pagar', 'a pagar'],
  vatAnywhere: ['iva', 'incidencia', 'isento'],
  vatFirst: ['taxa', 'base'],
  payment: [
    'multibanco',
    'mb way',
    'mb',
    'cartao',
    'numerario',
    'dinheiro',
    'troco',
    'visa',
    'mastercard',
  ],
  discount: ['descontos?', 'poupanca', 'promocao', 'ofertas?', 'cupao', 'cupoes', 'vale'],
  info: [
    'nif',
    'contribuinte',
    'atcud',
    'fatura simplificada',
    'fatura',
    'processado por programa',
    'operador',
    'caixa',
    'obrigado',
    'tel',
    'www',
  ],
} as const;

const RE = {
  total: word(KEYWORDS.total),
  vatAnywhere: word(KEYWORDS.vatAnywhere),
  vatFirst: word(KEYWORDS.vatFirst),
  payment: word(KEYWORDS.payment),
  discount: word(KEYWORDS.discount),
  info: word(KEYWORDS.info),
  subtotal: word(['subtotal']),
  totalFirst: /^total(?![a-z0-9])/,
  summary: /^total(?![a-z0-9])\s*(?:de\s+)?(?:descontos?|poupancas?|iva|desc\.?)(?![a-z0-9])/,
  summaryAlone: /^(?:poupancas?|descontos)$/,
  discountWords:
    /^(?:descontos?|poupanca|promocao|ofertas?|cupao|cupoes|vale|cartao|cliente|loja|imediato|promocional|de|do|da)$/,
  payableWords: /^(?:total|total a pagar|a pagar)$/,
  filler: /^(?:eur|€|:|[.\-_=*]+)$/i,
  percent: /\d{1,2}(?:[.,]\d+)?\s?%/,
  multi: /^(\d{1,2})\s?[x×X]\s?(\S+)((?:\s+\S+){0,2})$/,
  weight: /^(\S{1,12})\s?kg\s?[x×X]\s?([^\s/]{1,12})\s?(?:€|eur)?\/kg((?:\s+\S{1,16}){0,2})$/i,
  vatMark: /^(?:\(?[A-F]\)?|(\d{1,2}(?:[.,]\d+)?)%)$/,
} as const;

/** `A`-`F`, `(A)` or a 0-25 % rate. */
export function isVatMark(token: string): boolean {
  const m = RE.vatMark.exec(token);
  if (!m) return false;
  if (m[1] === undefined) return true;
  const rate = Number(m[1].replace(',', '.'));
  return rate >= 0 && rate <= 25;
}

export interface MultiLine {
  readonly qty: number;
  readonly unitCents: number;
  readonly totalCents: number | null;
  readonly vat: string | null;
  readonly repaired: boolean;
}
export interface WeightLine {
  readonly weightG: number;
  readonly perKgCents: number;
  readonly totalCents: number | null;
  readonly vat: string | null;
  readonly repaired: boolean;
}

export interface LineInfo {
  readonly cls: LineClass;
  readonly tokens: readonly string[];
  /** Per token: the amount it reads as, or null. */
  readonly amounts: readonly (ParsedAmount | null)[];
  readonly multi?: MultiLine;
  readonly weight?: WeightLine;
}

/** Optional trailing total and VAT mark of a multi/weight line. */
function tail(rest: string): { total: ParsedAmount | null; vat: string | null } | null {
  const toks = rest.trim().length === 0 ? [] : rest.trim().split(/\s+/);
  let total: ParsedAmount | null = null;
  let vat: string | null = null;
  for (const t of toks) {
    const a = parseAmount(t);
    if (a && total === null) total = a;
    else if (isVatMark(t) && vat === null) vat = t;
    else return null;
  }
  return { total, vat };
}

function readMulti(text: string): MultiLine | null {
  const m = RE.multi.exec(text);
  if (!m) return null;
  const unit = parseAmount(m[2] ?? '');
  const tl = tail(m[3] ?? '');
  const qty = Number(m[1]);
  if (!unit || !tl || qty < RECEIPT_BOUNDS.qty.min) return null;
  return {
    qty,
    unitCents: unit.value,
    totalCents: tl.total?.value ?? null,
    vat: tl.vat,
    repaired: unit.repaired || (tl.total?.repaired ?? false),
  };
}

function readWeight(text: string): WeightLine | null {
  if (text.length > 120) return null;
  const m = RE.weight.exec(text);
  if (!m) return null;
  const kg = parseAmount(m[1] ?? '', 'milli');
  const per = parseAmount(m[2] ?? '');
  const tl = tail(m[3] ?? '');
  if (!kg || !per || !tl) return null;
  return {
    weightG: kg.value,
    perKgCents: per.value,
    totalCents: tl.total?.value ?? null,
    vat: tl.vat,
    repaired: kg.repaired || per.repaired || (tl.total?.repaired ?? false),
  };
}

/**
 * The payable total: `total`, `total a pagar` or `a pagar`, in any spacing, with a currency, colon or
 * dot leaders, and the amount before or after. Product names and VAT marks do not qualify.
 */
function isBareTotal(
  tokens: readonly string[],
  amounts: readonly (ParsedAmount | null)[],
): boolean {
  const words = tokens
    .filter((t, i) => amounts[i] === null && !RE.filler.test(t))
    .map((t) => fold(t).replace(/(?:eur|[:.€])+$/g, ''))
    .filter((t) => t.length > 0);
  if (words.length === 0) return false;
  return RE.payableWords.test(words.join(' '));
}

/** Reads one line: its class and the tokens/amounts the item parser needs. */
export function readLine(text: string): LineInfo {
  const tokens = tokensOf(text);
  const amounts = tokens.map((t) => parseAmount(t));
  const count = amounts.filter((a) => a !== null).length;
  const base = { tokens, amounts };
  const f = fold(text);
  const hasAmount = count > 0;
  const startsWith = (re: RegExp): boolean => {
    const m = re.exec(f);
    return m !== null && m.index === 0;
  };

  if (RE.subtotal.test(f)) return { ...base, cls: 'subtotal' };
  if (hasAmount && isBareTotal(tokens, amounts)) return { ...base, cls: 'total' };
  const nameWords = tokens.filter((_, i) => amounts[i] === null).map((t) => fold(t));
  const anyNeg = amounts.some((a) => a !== null && a.value < 0);
  if (hasAmount && (RE.summary.test(f) || (!anyNeg && RE.summaryAlone.test(nameWords.join(' '))))) {
    return { ...base, cls: 'summary' };
  }
  if (RE.vatAnywhere.test(f) || (startsWith(RE.vatFirst) && count >= 2)) {
    return { ...base, cls: 'vat' };
  }
  const t = text.trim();
  const multi = readMulti(t);
  if (multi) return { ...base, cls: 'multi', multi };
  const weight = readWeight(t);
  if (weight) return { ...base, cls: 'weight', weight };
  // A % rate with two amounts and no item shape is a VAT summary row.
  if (RE.percent.test(f) && count >= 2 && !readItemShape(tokens, amounts)) {
    return { ...base, cls: 'vat' };
  }
  if (hasAmount && RE.discount.test(f)) {
    // A discount is a whole-word keyword with a negative amount, or a short line made only of
    // discount words and one amount. A product that merely starts with such a word stays an item.
    const onlyDiscountWords =
      nameWords.length <= 3 && nameWords.every((w) => RE.discountWords.test(w));
    if (anyNeg || (count === 1 && startsWith(RE.discount) && onlyDiscountWords)) {
      return { ...base, cls: 'discount' };
    }
  }
  if (startsWith(RE.payment)) return { ...base, cls: 'payment' };
  if (RE.info.test(f) && !hasAmount) {
    return { ...base, cls: 'info' };
  }
  if (readItemShape(tokens, amounts)) return { ...base, cls: 'item' };
  return { ...base, cls: 'unknown' };
}

export function classifyLine(text: string): LineClass {
  return readLine(text).cls;
}

export interface ItemShape {
  readonly name: string;
  readonly qty: number | null;
  readonly unitCents: number | null;
  readonly totalCents: number;
  readonly vat: string | null;
  readonly repaired: boolean;
  /** A leading number that might be a quantity was kept in the name. */
  readonly uncertain: boolean;
}

/** Text plus a final amount, an optional VAT mark before or after it and an optional leading quantity. */
export function readItemShape(
  tokens: readonly string[],
  amounts: readonly (ParsedAmount | null)[],
): ItemShape | null {
  let start = 0;
  let end = tokens.length;
  let vat: string | null = null;
  const last = tokens[end - 1];
  if (last !== undefined && amounts[end - 1] === null && isVatMark(last)) {
    vat = last;
    end -= 1;
  }
  const total = end > 0 ? amounts[end - 1] : null;
  if (!total) return null;
  end -= 1;
  const prev = tokens[end - 1];
  if (
    vat === null &&
    end > 0 &&
    prev !== undefined &&
    amounts[end - 1] === null &&
    isVatMark(prev)
  ) {
    vat = prev;
    end -= 1;
  }
  const first = tokens[start];
  if (vat === null && first !== undefined && end - start > 1 && /^\(?[A-F]\)?$/.test(first)) {
    vat = first;
    start += 1;
  }
  let qty: number | null = null;
  let unit: ParsedAmount | null = null;
  let uncertain = false;
  const lead = tokens[start];
  if (lead !== undefined && /^\d{1,2}$/.test(lead) && end - start > 1) {
    const q = Number(lead);
    const u = end - start > 2 ? amounts[end - 1] : null;
    if (u && q >= RECEIPT_BOUNDS.qty.min) {
      // A leading integer is a quantity only when a unit price column agrees with the total.
      if (Math.abs(q * u.value - total.value) <= RECEIPT_BOUNDS.checkToleranceCents) {
        qty = q;
        start += 1;
        unit = u;
        end -= 1;
      } else {
        // The unit price does not explain the number: keep it in the name, ask for review.
        uncertain = true;
        end -= 1;
      }
    } else {
      uncertain = true;
    }
  }
  const name = tokens.slice(start, end).join(' ');
  if (!/\p{L}/u.test(name)) return null;
  const repaired = total.repaired || (unit?.repaired ?? false);
  return {
    name,
    qty,
    unitCents: unit?.value ?? null,
    totalCents: total.value,
    vat,
    repaired,
    uncertain,
  };
}
