import fc from 'fast-check';
import type { ReceiptLine } from '../../src/receipts/types';

/** Synthetic receipt generator for property tests (invented names; fictional store). */
export interface GenItem {
  readonly name: string;
  readonly qty: number;
  readonly unitCents: number;
  /** Set for a weight line: grams and cents per kg. */
  readonly weightG: number | null;
  readonly discountCents: number;
}
export const LAYOUTS = ['below', 'qtyFirst', 'vatFirst', 'weightAbove'] as const;
export type Layout = (typeof LAYOUTS)[number];

const WORDS = [
  'ARROZ',
  'LEITE',
  'QUEIJO',
  'MACA',
  'PERA',
  'SOPA',
  'FARINHA',
  'AZEITE',
  'BOLACHA',
  'SUMO',
  'CAFE',
  'CEBOLA',
  'MASSA',
  'ATUM',
  'NATAS',
  'CHA',
  'SAL',
  'OVOS',
  'TOMATE',
  'IOGURTE',
];
const SIZES = ['', ' 1KG', ' 500G', ' 1L', ' 250ML', ' 6X1L', ' 12UN'];
const marks = ['A', 'B', 'C'];

const fmt = (cents: number): string => {
  const abs = Math.abs(cents);
  return `${String(Math.floor(abs / 100))},${String(abs % 100).padStart(2, '0')}`;
};
export const money = fmt;
const kg = (g: number): string =>
  `${String(Math.floor(g / 1000))},${String(g % 1000).padStart(3, '0')}`;
export const weightTotal = (g: number, perKg: number): number => Math.round((g * perKg) / 1000);
export const itemTotal = (i: GenItem): number =>
  i.weightG === null ? i.qty * i.unitCents : weightTotal(i.weightG, i.unitCents);

export const itemArb: fc.Arbitrary<GenItem> = fc
  .record({
    a: fc.constantFrom(...WORDS),
    b: fc.constantFrom(...WORDS),
    size: fc.constantFrom(...SIZES),
    loose: fc.boolean(),
    qty: fc.integer({ min: 1, max: 9 }),
    unitCents: fc.integer({ min: 20, max: 3000 }),
    weightG: fc.integer({ min: 100, max: 4000 }),
    disc: fc.integer({ min: 0, max: 100 }),
    hasDisc: fc.boolean(),
  })
  .map((r) => {
    const base = {
      name: `${r.a} ${r.b}${r.loose ? '' : r.size}`,
      qty: r.loose ? 1 : r.qty,
      unitCents: r.unitCents,
      weightG: r.loose ? r.weightG : null,
    };
    const total = itemTotal({ ...base, discountCents: 0 });
    return { ...base, discountCents: r.hasDisc ? Math.min(r.disc, total - 1) : 0 };
  })
  .filter((i) => itemTotal(i) >= 2 && (i.weightG === null || i.unitCents > 0));

export const layoutArb = fc.constantFrom(...LAYOUTS);

/** Lines of one item in a layout. */
export function itemLines(i: GenItem, layout: Layout, mark: string): string[] {
  const total = itemTotal(i);
  const out: string[] = [];
  if (i.weightG !== null) {
    const w = `${kg(i.weightG)} kg x ${fmt(i.unitCents)} EUR/kg`;
    if (layout === 'weightAbove') out.push(w, `${i.name} ${fmt(total)} ${mark}`);
    else out.push(`${i.name} ${fmt(total)} ${mark}`, w);
  } else if (layout === 'qtyFirst') {
    out.push(`${String(i.qty)} ${i.name} ${fmt(i.unitCents)} ${fmt(total)}`);
  } else if (layout === 'vatFirst') {
    out.push(
      i.qty > 1
        ? `(${mark}) ${String(i.qty)} ${i.name} ${fmt(i.unitCents)} ${fmt(total)}`
        : `(${mark}) ${i.name} ${fmt(total)}`,
    );
  } else {
    out.push(`${i.name} ${fmt(total)} ${mark}`);
    if (i.qty > 1) out.push(`${String(i.qty)} x ${fmt(i.unitCents)}`);
  }
  if (i.discountCents > 0) out.push(`Desconto -${fmt(i.discountCents)}`);
  return out;
}

export const HEADER = [
  'Loja Exemplo, Lda',
  'Rua Inventada 1',
  'NIF 999999990',
  'Fatura simplificada FS A/1',
];
export const NOISE = {
  info: ['Operador 3 Caixa 2', 'Obrigado pela sua visita', 'www.exemplo.invalid', 'ATCUD ABCD-1'],
  vat: ['IVA 23% 10,00 2,30', 'Taxa 6% 5,00 0,30', 'Incidencia 15,00'],
  payment: ['Multibanco 20,00', 'Numerario 20,00', 'Troco 1,00', 'Visa 10,00'],
} as const;

/** A whole receipt: header, items, subtotal, total, then VAT/payment/info lines. */
export function buildReceipt(
  items: readonly GenItem[],
  layout: Layout,
  tail: readonly string[] = [],
): { lines: ReceiptLine[]; totalCents: number } {
  const body = items.flatMap((i, n) => itemLines(i, layout, marks[n % marks.length] ?? 'A'));
  const totalCents = items.reduce((s, i) => s + itemTotal(i) - i.discountCents, 0);
  const lines = [
    ...HEADER,
    '12-03-2026 18:42',
    ...body,
    `Subtotal ${fmt(totalCents)}`,
    `Total a pagar ${fmt(totalCents)}`,
    ...tail,
  ].map((text) => ({ text }));
  return { lines, totalCents };
}
