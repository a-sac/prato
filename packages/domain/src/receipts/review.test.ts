import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { IsoDate } from '../dates';
import { productIndex, type ProductIndex } from '../grocery/products';
import { validatePricePoint } from '../prices/validate';
import {
  guessStore,
  packFromName,
  receiptName,
  suggestMatch,
  type ReceiptStoreProduct,
} from './match';
import {
  receiptConfidence,
  reviewState,
  rowFromItem,
  toReceiptPoints,
  type CurrentStoreProduct,
  type ReviewRow,
} from './review';
import type { ParsedItem } from './types';

const TODAY = '2026-12-15' as IsoDate;

const item = (over: Partial<ParsedItem> = {}): ParsedItem => ({
  line: 0,
  name: 'LEITE UHT M/GORDO 1L',
  qty: 1,
  weightG: null,
  unitPriceCents: 89,
  totalCents: 89,
  discountCents: 0,
  vatMark: 'A',
  ocrConf: null,
  flags: [],
  ...over,
});

const index: ProductIndex = productIndex({
  catalog: [],
  foods: new Map(),
  reference: [
    { name: 'Leite meio gordo', aisle: 'dairy' },
    { name: 'Banana', aisle: 'produce' },
    { name: 'Pao de forma', aisle: 'dryGoods' },
  ],
  household: [],
});

const sp = (over: Partial<ReceiptStoreProduct> = {}): ReceiptStoreProduct => ({
  storeId: 's1',
  key: 'name:leite uht meio gordo',
  unit: 'ml',
  packSize: 1000,
  loose: false,
  archived: false,
  label: 'LEITE UHT M/GORDO 1L',
  ...over,
});
const ctx = (storeProducts: ReceiptStoreProduct[] = []) => ({
  index,
  storeProducts,
  storeId: 's1',
  today: TODAY,
});

describe('receiptName (AC6)', () => {
  it('strips VAT marks, quantities and amounts', () => {
    expect(receiptName({ name: '2 x LEITE  UHT 1,78 A', vatMark: 'A' })).toBe('LEITE UHT');
    expect(receiptName({ name: 'BANANA (B) 6%', vatMark: 'B' })).toBe('BANANA');
    expect(receiptName({ name: 'VINHO TINTO 0,75L' })).toBe('VINHO TINTO 0,75L');
    expect(receiptName({ name: 'AGUA 0,33L' })).toBe('AGUA 0,33L');
    expect(receiptName({ name: 'LEITE 1,25L A', vatMark: 'A' })).toBe('LEITE 1,25L');
    expect(receiptName({ name: 'CERVEJA 6X0,33L 2,99' })).toBe('CERVEJA 6X0,33L');
    expect(receiptName({ name: 'ARROZ 1,500KG' })).toBe('ARROZ 1,500KG');
    expect(receiptName({ name: 'x'.repeat(200) }).length).toBe(80);
    expect(receiptName({ name: 'VITAMINA C', vatMark: null })).toBe('VITAMINA C');
    expect(receiptName({ name: 'SUMO LARANJA E', vatMark: 'A' })).toBe('SUMO LARANJA E');
  });
  it('keeps a spaced decimal pack size', () => {
    expect(receiptName({ name: 'AGUA 0,33 L' })).toBe('AGUA 0,33 L');
    expect(receiptName({ name: 'ARROZ 1,25 KG' })).toBe('ARROZ 1,25 KG');
    expect(receiptName({ name: 'LEITE 1,50 L 0,89 A', vatMark: 'A' })).toBe('LEITE 1,50 L');
    expect(receiptName({ name: 'LEITE 1,25 L A', vatMark: 'A' })).toBe('LEITE 1,25 L');
    expect(receiptName({ name: 'CERVEJA 6 X 0,33 L 2,99' })).toBe('CERVEJA 6 X 0,33 L');
    expect(packFromName(receiptName({ name: 'AGUA 0,33 L' }), 'ml')).toBe(330);
    expect(packFromName(receiptName({ name: 'ARROZ 1,25 KG' }), 'g')).toBe(1250);
  });
  it('is plain text', () => {
    expect(
      receiptName({ name: `PAO${String.fromCharCode(0)}${String.fromCharCode(0x202e)}FORMA` }),
    ).toBe('PAO FORMA');
  });
});

describe('packFromName (AC6)', () => {
  it.each([
    ['LEITE 500G', 'g', 500],
    ['ARROZ 1KG', 'g', 1000],
    ['LEITE 1L', 'ml', 1000],
    ['SUMO 33CL', 'ml', 330],
    ['VINHO 750ML', 'ml', 750],
    ['AGUA 6X1L', 'ml', 6000],
    ['IOGURTE 4X125G', 'g', 500],
    ['OVOS 12UN', 'unit', 12],
    ['OVOS 12 UN', 'unit', 12],
    ['LEITE 1L', 'g', null],
    ['ARROZ 1KG', 'ml', null],
    ['ARROZ 1KG', 'unit', null],
    ['PAO', 'g', null],
    ['VINHO 0,75L', 'ml', 750],
    ['AGUA 0,33L', 'ml', 330],
    ['CERVEJA 6X0,33L', 'ml', 1980],
    ['MG 5', 'g', null],
  ] as const)('%s in %s', (name, unit, expected) => {
    expect(packFromName(name, unit)).toBe(expected);
  });
});

describe('suggestMatch (AC6)', () => {
  it('remembers a live product of the chosen store by its label', () => {
    const m = suggestMatch(item(), ctx([sp()]));
    expect(m).toEqual({
      kind: 'remembered',
      key: 'name:leite uht meio gordo',
      unit: 'ml',
      packSize: 1000,
      loose: false,
    });
  });
  it('does not remember a product of the other mode (loose vs packed)', () => {
    const weighed = item({ name: 'BANANA', weightG: 532, unitPriceCents: 199 });
    const m = suggestMatch(
      weighed,
      ctx([sp({ label: 'BANANA', key: 'name:banana', loose: false })]),
    );
    expect(m.kind).not.toBe('remembered');
    expect(m.loose).toBe(true);
    const packed = item({ name: 'BANANA', weightG: null });
    const r = suggestMatch(packed, ctx([sp({ label: 'BANANA', key: 'name:banana', loose: true })]));
    expect(r.kind).not.toBe('remembered');
    expect(r.loose).toBe(false);
  });
  it('never remembers archived or other-store products', () => {
    expect(suggestMatch(item(), ctx([sp({ archived: true })])).kind).not.toBe('remembered');
    expect(suggestMatch(item(), ctx([sp({ storeId: 's2' })])).kind).not.toBe('remembered');
  });
  it('suggests catalog products, widening abbreviations', () => {
    const m = suggestMatch(item(), ctx());
    expect(m.kind).toBe('suggested');
    if (m.kind === 'suggested') {
      expect(m.suggestions.map((s) => s.name)).toContain('Leite meio gordo');
      expect(m.suggestions.length).toBeLessThanOrEqual(3);
    }
  });
  it('suggests loose for weight items and none when nothing fits', () => {
    const m = suggestMatch(item({ name: 'BANANA', weightG: 532, unitPriceCents: 199 }), ctx());
    expect(m).toMatchObject({ kind: 'suggested', loose: true });
    expect(suggestMatch(item({ name: 'ZZZQ XXYY' }), ctx())).toEqual({
      kind: 'none',
      loose: false,
    });
  });
  it('is deterministic and never remembers archived or foreign products (property)', () => {
    // Names and labels come from one small pool so the remembered branch is reached often.
    const pool = ['LEITE 1L', 'BANANA', 'ARROZ 1KG', 'PAO FORMA', 'Leite 1l'];
    let remembered = 0;
    fc.assert(
      fc.property(
        fc.constantFrom(...pool),
        fc.array(
          fc.record({
            storeId: fc.constantFrom('s1', 's2'),
            archived: fc.boolean(),
            label: fc.option(fc.constantFrom(...pool), { nil: null }),
            loose: fc.boolean(),
          }),
          { maxLength: 6 },
        ),
        (name, ps) => {
          const products = ps.map((p, i) => sp({ ...p, key: `name:p${String(i)}` }));
          const a = suggestMatch(item({ name }), ctx(products));
          expect(suggestMatch(item({ name }), ctx(products))).toEqual(a);
          if (a.kind === 'remembered') {
            remembered++;
            const p = products.find((x) => x.key === a.key);
            expect(p?.archived).toBe(false);
            expect(p?.storeId).toBe('s1');
          }
        },
      ),
      { numRuns: 200, seed: 62 },
    );
    expect(remembered).toBeGreaterThan(0);
  });
});

describe('guessStore (AC7)', () => {
  const stores = [
    { id: 'a', name: 'Loja Exemplo' },
    { id: 'b', name: 'Mercado' },
  ];
  it('matches one whole-word store name', () => {
    expect(guessStore(['LOJA EXEMPLO, Lda', 'Rua 1'], stores)?.id).toBe('a');
  });
  it('is null on none, several or partial words', () => {
    expect(guessStore(['Outra'], stores)).toBeNull();
    expect(guessStore(['Loja Exemplo', 'Mercado'], stores)).toBeNull();
    expect(guessStore(['Supermercado'], stores)).toBeNull();
  });
});

const base = (over: Partial<ReviewRow> = {}): ReviewRow => ({
  ticked: true,
  label: 'LEITE',
  key: 'name:leite',
  unit: 'ml',
  packSize: 1000,
  loose: false,
  priceCents: 89,
  priceEdited: false,
  origin: 'pdf',
  ocrConf: null,
  flags: [],
  ...over,
});

describe('defaults and confidence (AC7)', () => {
  it('pre-ticks only remembered rows with no flag', () => {
    const rem = suggestMatch(item(), ctx([sp()]));
    expect(rowFromItem(item(), rem, 'pdf').ticked).toBe(true);
    expect(rowFromItem(item({ flags: ['checkLine'] }), rem, 'pdf').ticked).toBe(false);
    const sug = suggestMatch(item(), ctx());
    const row = rowFromItem(item(), sug, 'pdf');
    expect(row.ticked).toBe(false);
    expect(row.key).toBeNull();
    expect(
      rowFromItem(item({ name: 'ZZZQ' }), suggestMatch(item({ name: 'ZZZQ' }), ctx()), 'pdf')
        .ticked,
    ).toBe(false);
  });
  it('rates confidence', () => {
    expect(receiptConfidence(base())).toBe('high');
    expect(receiptConfidence(base({ origin: 'ocr', ocrConf: 85 }))).toBe('high');
    expect(receiptConfidence(base({ origin: 'ocr', ocrConf: 79 }))).toBe('medium');
    expect(receiptConfidence(base({ flags: ['lowConf'] }))).toBe('medium');
    expect(receiptConfidence(base({ origin: 'ocr', ocrConf: 10, priceEdited: true }))).toBe('high');
  });
});

describe('toReceiptPoints (AC7)', () => {
  const on = '2026-12-10' as IsoDate;
  it('keeps ticked complete rows; loose rows carry no packSize', () => {
    const out = toReceiptPoints(
      [
        base(),
        base({ ticked: false, key: 'name:b' }),
        base({ key: null }),
        base({ key: 'name:banana', unit: 'g', loose: true, packSize: null, priceCents: 199 }),
        base({ key: 'name:c', packSize: null }),
      ],
      's1',
      on,
    );
    expect(out.rows).toEqual([0, 3]);
    expect(out.points[0]).toEqual({
      key: 'name:leite',
      packSize: 1000,
      label: 'LEITE',
      priceCents: 89,
      confidence: 'high',
    });
    expect(out.points[1]).toMatchObject({ loose: true });
    expect(out.points[1]).not.toHaveProperty('packSize');
  });
  it('merges equal duplicates and flags different prices', () => {
    const out = toReceiptPoints([base(), base(), base({ priceCents: 95 })], 's1', on);
    expect(out.rows).toEqual([0]);
    expect(out.duplicates).toEqual([2]);
  });
  it('always passes validatePricePoint, only ticked, at most 100 (property)', () => {
    const rowArb = fc.record({
      ticked: fc.boolean(),
      key: fc.option(fc.constantFrom('name:a', 'name:b', 'name:c'), { nil: null }),
      unit: fc.constantFrom('g', 'ml', 'unit' as const),
      packSize: fc.option(fc.integer({ min: -5, max: 30_000 }), { nil: null }),
      loose: fc.boolean(),
      priceCents: fc.option(fc.integer({ min: -5, max: 200_000 }), { nil: null }),
      priceEdited: fc.boolean(),
      origin: fc.constantFrom('pdf', 'ocr' as const),
      ocrConf: fc.option(fc.integer({ min: 0, max: 100 }), { nil: null }),
      label: fc.string({ maxLength: 10 }),
      flags: fc.constantFrom([], ['lowConf'] as const),
    });
    fc.assert(
      fc.property(fc.array(rowArb, { maxLength: 150 }), (rows) => {
        const out = toReceiptPoints(rows, 's1', on);
        expect(out.points.length).toBeLessThanOrEqual(100);
        out.points.forEach((p, n) => {
          const r = rows[out.rows[n] ?? -1];
          expect(r?.ticked).toBe(true);
          const v = validatePricePoint(
            { ...p, unit: r?.unit, source: 'receipt', observedOn: on },
            { today: on, previous: null },
          );
          expect(v.ok).toBe(true);
        });
      }),
      { numRuns: 200, seed: 62 },
    );
  });
  it('reports ticked rows it cannot save', () => {
    const out = toReceiptPoints(
      [base({ loose: true, unit: 'unit', packSize: null }), base({ label: '' }), base()],
      's1',
      on,
    );
    expect(out.rows).toEqual([2]);
    expect(out.skipped).toEqual([0, 1]);
  });
  it('skips rows past the cap and reports them', () => {
    const rows = Array.from({ length: 101 }, (_, n) => base({ key: `name:k${String(n)}` }));
    const out = toReceiptPoints(rows, 's1', on);
    expect(out.points.length).toBe(100);
    expect(out.skipped).toEqual([100]);
  });
  it('groups rows from a small pool (property)', () => {
    const rowArb = fc.record({
      key: fc.constantFrom('name:a', 'name:b'),
      packSize: fc.constantFrom(500, 1000),
      loose: fc.boolean(),
      priceCents: fc.constantFrom(89, 95),
      ticked: fc.boolean(),
    });
    fc.assert(
      fc.property(fc.array(rowArb, { maxLength: 30 }), (specs) => {
        const rows = specs.map((s) =>
          base({ ...s, unit: 'ml', packSize: s.loose ? null : s.packSize }),
        );
        const out = toReceiptPoints(rows, 's1', on);
        const ids = out.points.map((p) => `${p.key}|${p.loose ? 'loose' : String(p.packSize)}`);
        expect(new Set(ids).size).toBe(ids.length);
        const asc = (a: readonly number[]) => a.every((v, n) => n === 0 || v > (a[n - 1] ?? 0));
        expect(asc(out.rows)).toBe(true);
        expect(asc(out.duplicates)).toBe(true);
        expect(out.duplicates.filter((d) => out.rows.includes(d))).toEqual([]);
        rows.forEach((r, i) => {
          if (!r.ticked) {
            expect([...out.rows, ...out.duplicates, ...out.skipped]).not.toContain(i);
            return;
          }
          const id = `${String(r.key)}|${r.loose ? 'loose' : String(r.packSize)}`;
          const p = out.points[ids.indexOf(id)];
          expect(p).toBeDefined();
          if (out.rows.includes(i)) return;
          if (out.duplicates.includes(i)) expect(p?.priceCents).not.toBe(r.priceCents);
          else expect(p?.priceCents).toBe(r.priceCents);
        });
      }),
      { numRuns: 200, seed: 63 },
    );
  });
});

describe('reviewState', () => {
  const current = (
    over: Partial<CurrentStoreProduct['price'] & object> = {},
  ): CurrentStoreProduct[] => [
    {
      key: 'name:leite uht meio gordo',
      name: 'Leite',
      packSize: 1000,
      loose: false,
      price: {
        priceCents: 89,
        unitPrice: { cents: 89, per: 'l' },
        observedOn: TODAY,
        source: 'receipt',
        ...over,
      },
    },
  ];
  const run = (
    over: Partial<Parameters<typeof reviewState>[0]> = {},
    items = [item()],
    storeProducts = [sp()],
  ) =>
    reviewState({
      items,
      origin: 'pdf',
      match: ctx(storeProducts),
      current: current(),
      edits: {},
      date: TODAY,
      dateOk: true,
      ...over,
    });

  it('marks a price already saved for the date as unticked and still complete', () => {
    const [row] = run().items;
    expect(row?.alreadySaved).toBe(true);
    expect(row?.row.ticked).toBe(false);
    expect(row?.complete).toBe(true);
  });

  it('flags a price more than x3 away until confirmed, and a server jump likewise', () => {
    const edits = { 0: { priceText: '5,00' } };
    expect(run({ edits }).items[0]?.jump).toEqual({ previousCents: 89 });
    expect(run({ edits: { 0: { ...edits[0], confirmed: true } } }).items[0]?.jump).toBeNull();
    expect(run({ edits: { 0: { serverJump: 12 } } }).items[0]?.jump).toEqual({ previousCents: 12 });
    expect(run({ edits: { 0: { serverJump: 12, confirmed: true } } }).items[0]?.jump).toBeNull();
  });

  it('an incomplete ticked row blocks; complete rows agree with toReceiptPoints', () => {
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom('0,89', '1,20', 'x', '', '0'), { minLength: 1, maxLength: 4 }),
        (prices) => {
          const items = prices.map((_, line) =>
            item({ line, name: `LEITE UHT M/GORDO ${String(line)}L` }),
          );
          const edits = Object.fromEntries(
            prices.map((priceText, line) => [line, { priceText, ticked: true }]),
          );
          const out = run({ edits, current: [] }, items);
          out.items.forEach((v, n) => {
            if (v.complete) expect(out.points.rows).toContain(n);
            if (v.row.key === null) expect(v.complete).toBe(false);
            if (!v.priceValid) expect(v.complete).toBe(false);
          });
        },
      ),
      { numRuns: 100, seed: 62 },
    );
  });

  it('builds points for today while the date is not acceptable', () => {
    const out = run({
      date: '2999-01-01',
      dateOk: false,
      current: [],
      edits: { 0: { ticked: true } },
    });
    expect(out.points.points).toHaveLength(1);
  });
});
