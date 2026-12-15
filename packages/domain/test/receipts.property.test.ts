import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { addDays, daysBetween, type IsoDate } from '../src/dates';
import { parseAmount } from '../src/receipts/amount';
import {
  buildReceipt,
  HEADER,
  itemArb,
  itemTotal,
  layoutArb,
  money,
  NOISE,
  type GenItem,
  type Layout,
} from './arbitraries/receipts';
import { findReceiptDate, parseReceipt } from '../src/receipts/parse';
import { linesFromTextItems } from '../src/receipts/pdf-lines';
import { RECEIPT_BOUNDS } from '../src/receipts/bounds';

const RUN = { numRuns: 200, seed: 62_001 } as const;
const TODAY = '2026-12-15' as IsoDate;

/** A weight line above its item can bind to an unbound plain item above it when totals coincide. */
function ambiguous(items: readonly GenItem[], layout: Layout): boolean {
  if (layout !== 'weightAbove') return false;
  return items.some((it, n) => {
    const prev = items[n - 1];
    return (
      it.weightG !== null &&
      prev?.weightG === null &&
      prev.qty === 1 &&
      itemTotal(prev) === itemTotal(it)
    );
  });
}
const anyReceiptArb = fc.tuple(fc.array(itemArb, { minLength: 1, maxLength: 12 }), layoutArb);
const receiptArb = anyReceiptArb.filter(([items, layout]) => !ambiguous(items, layout));

const strip = (r: ReturnType<typeof parseReceipt>) => r.items.map((i) => ({ ...i, line: 0 }));

describe('parseReceipt properties (062a)', () => {
  it('recovers every item and the sum in all four layouts', () => {
    fc.assert(
      fc.property(receiptArb, ([items, layout]) => {
        const { lines, totalCents } = buildReceipt(items, layout);
        const r = parseReceipt(lines, TODAY);
        expect(r.items.map((i) => i.name)).toEqual(items.map((i) => i.name));
        expect(r.items.map((i) => i.qty)).toEqual(items.map((i) => i.qty));
        expect(r.items.map((i) => i.unitPriceCents)).toEqual(items.map((i) => i.unitCents));
        expect(r.items.map((i) => i.totalCents)).toEqual(items.map(itemTotal));
        expect(r.items.map((i) => i.discountCents)).toEqual(items.map((i) => i.discountCents));
        expect(r.items.map((i) => i.weightG)).toEqual(items.map((i) => i.weightG));
        expect(r.items.every((i) => i.flags.length === 0)).toBe(true);
        expect(r.totalCents).toBe(totalCents);
        expect(r.sumMatches).toBe(true);
        expect(r.unparsed).toBe(0);
        expect(r.date).toBe('2026-03-12');
      }),
      RUN,
    );
  });

  it('a wrong weight bind is never silent: a receipt that is not recovered exactly has a flagged item', () => {
    fc.assert(
      fc.property(anyReceiptArb, ([items, layout]) => {
        const r = parseReceipt(buildReceipt(items, layout).lines, TODAY);
        const exact =
          r.items.length === items.length &&
          r.items.every((i, n) => i.name === items[n]?.name && i.weightG === items[n].weightG);
        expect(exact || r.items.some((i) => i.flags.includes('checkLine'))).toBe(true);
      }),
      RUN,
    );
  });

  it('info, VAT and payment lines between item blocks never change the items', () => {
    const noise = fc.constantFrom(...NOISE.info, ...NOISE.vat, ...NOISE.payment);
    fc.assert(
      fc.property(receiptArb, fc.array(noise, { maxLength: 4 }), ([items, layout], extra) => {
        const plain = buildReceipt(items, layout);
        const head = HEADER.length + 1;
        const lines = [...plain.lines];
        // insert after the header (before the first block) and after the last item block
        const totalAt = lines.findIndex((l) => l.text.startsWith('Subtotal'));
        lines.splice(totalAt, 0, ...extra.map((text) => ({ text })));
        lines.splice(head, 0, ...extra.map((text) => ({ text })));
        const r = parseReceipt(lines, TODAY);
        expect(strip(r)).toEqual(strip(parseReceipt(plain.lines, TODAY)));
        expect(r.sumMatches).toBe(true);
      }),
      RUN,
    );
  });

  it('nothing after the total is an item', () => {
    fc.assert(
      fc.property(receiptArb, fc.array(itemArb, { maxLength: 4 }), ([items, layout], more) => {
        const base = buildReceipt(items, layout);
        const after = buildReceipt(more, 'below').lines.slice(HEADER.length + 1);
        const r = parseReceipt([...base.lines, ...after], TODAY);
        expect(strip(r)).toEqual(strip(parseReceipt(base.lines, TODAY)));
        expect(r.totalCents).toBe(base.totalCents);
      }),
      RUN,
    );
  });

  it('is total on arbitrary strings and stays bounded', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            text: fc.string({ maxLength: 300 }),
            conf: fc.option(fc.integer({ min: 0, max: 100 })),
          }),
          {
            maxLength: 500,
          },
        ),
        (raw) => {
          const lines = raw.map((l) =>
            l.conf === null ? { text: l.text } : { text: l.text, conf: l.conf },
          );
          const r = parseReceipt(lines, TODAY);
          expect(r.items.length).toBeLessThanOrEqual(RECEIPT_BOUNDS.maxItems);
          expect(r.header.length).toBeLessThanOrEqual(RECEIPT_BOUNDS.headerLines);
          for (const i of r.items) {
            expect(i.qty).toBeGreaterThanOrEqual(1);
            expect(i.qty).toBeLessThanOrEqual(99);
            expect(i.discountCents).toBeGreaterThanOrEqual(0);
            expect(i.discountCents).toBeLessThanOrEqual(Math.max(i.totalCents, 0));
          }
        },
      ),
      RUN,
    );
  });

  it('is total on receipt-like noise made of amounts, markers and keywords', () => {
    const piece = fc.constantFrom(
      '1,89',
      '2 x',
      'kg',
      '0,5',
      '€/kg',
      'A',
      '(B)',
      '6%',
      'TOTAL',
      'Desconto',
      '-0,10',
      'LEITE',
      'x',
      '×',
      '12',
    );
    fc.assert(
      fc.property(
        fc.array(
          fc.array(piece, { maxLength: 7 }).map((p) => ({ text: p.join(' ') })),
          { maxLength: 40 },
        ),
        (lines) => {
          expect(() => parseReceipt(lines, TODAY)).not.toThrow();
        },
      ),
      RUN,
    );
  });
});

describe('parseAmount properties', () => {
  it('round-trips Intl pt-PT money and never repairs clean numerics', () => {
    const f = new Intl.NumberFormat('pt-PT', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 99_999_999 }), (cents) => {
        expect(parseAmount(f.format(cents / 100))).toEqual({ value: cents, repaired: false });
        expect(parseAmount(`${money(cents)}€`)?.value).toBe(cents);
        expect(parseAmount(`-${money(cents)}`)?.value ?? 0).toBe(cents === 0 ? 0 : -cents);
      }),
      RUN,
    );
  });
  it('never throws on arbitrary tokens', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 40 }), (s) => {
        parseAmount(s);
        parseAmount(s, 'milli');
      }),
      RUN,
    );
  });
});

describe('linesFromTextItems properties', () => {
  const itemA = fc.record({
    str: fc.constantFrom('LEITE', '1,89', 'PAO', 'Total', 'x', '0,50'),
    x: fc.integer({ min: 0, max: 600 }),
    y: fc.integer({ min: 0, max: 800 }),
    h: fc.constant(10),
  });
  it('is permutation-invariant and uses each item once', () => {
    fc.assert(
      fc.property(fc.array(itemA, { maxLength: 60 }), fc.infiniteStream(fc.nat()), (items, rnd) => {
        const shuffled = [...items]
          .map((it) => ({ it, k: rnd.next().value as number }))
          .sort((a, b) => a.k - b.k)
          .map((e) => e.it);
        const a = linesFromTextItems(items);
        expect(linesFromTextItems(shuffled)).toEqual(a);
        const words = a.flatMap((l) => l.split(' ')).sort();
        const expected = items.flatMap((i) => i.str.split(' ')).sort();
        expect(words).toEqual(expected);
      }),
      RUN,
    );
  });
});

describe('findReceiptDate properties', () => {
  it('never returns a future or older-than-730-days date', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -2000, max: 400 }),
        fc.constantFrom('-', '/', '.'),
        (offset, sep) => {
          const iso = addDays(TODAY, offset);
          const [y, m, d] = iso.split('-') as [string, string, string];
          const found = findReceiptDate([{ text: `${d}${sep}${m}${sep}${y}` }], TODAY);
          if (found === null) {
            expect(offset > 0 || offset < -730).toBe(true);
          } else {
            expect(found).toBe(iso);
            expect(daysBetween(found, TODAY)).toBeGreaterThanOrEqual(0);
            expect(daysBetween(found, TODAY)).toBeLessThanOrEqual(730);
          }
        },
      ),
      RUN,
    );
  });
});
