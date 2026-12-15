import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { IsoDate } from '../src/dates';
import { parseReceipt } from '../src/receipts';

const TODAY = '2026-12-15' as IsoDate;
const fixture = (name: string): { text: string }[] =>
  readFileSync(new URL(`../src/receipts/__fixtures__/${name}.txt`, import.meta.url), 'utf8')
    .split('\n')
    .filter((l) => l.length > 0)
    .map((text) => ({ text }));

describe('parseReceipt fixtures (AC4)', () => {
  const read = (n: string) => parseReceipt(fixture(n), TODAY);
  const brief = (n: string) =>
    read(n).items.map((i) => [i.name, i.qty, i.unitPriceCents, i.totalCents, i.discountCents]);

  it('a: multi line below, weight line below, item discount', () => {
    const r = read('a-columns');
    expect(brief('a-columns')).toEqual([
      ['LEITE UHT MEIO GORDO 1L', 2, 89, 178, 0],
      ['PAO DE FORMA 500G', 1, 149, 149, 0],
      ['BANANA', 1, 199, 106, 0],
      ['IOGURTE NATURAL 4X125G', 1, 129, 129, 30],
      ['DETERGENTE LOUCA 1L', 1, 239, 239, 0],
    ]);
    expect(r.items[2]?.weightG).toBe(532);
    expect(r.items[0]?.vatMark).toBe('A');
    expect(r.date).toBe('2026-03-12');
    expect(r.totalCents).toBe(771);
    expect(r.sumCents).toBe(771);
    expect(r.sumMatches).toBe(true);
    expect(r.unparsed).toBe(0);
    expect(r.header).toHaveLength(8);
    expect(r.items.every((i) => i.flags.length === 0)).toBe(true);
  });
  it('b: quantity first columns', () => {
    expect(brief('b-qty-first')).toEqual([
      ['ARROZ AGULHA 1KG', 3, 110, 330, 0],
      ['1 AZEITE VIRGEM 750ML', 1, 599, 599, 0],
      ['OVOS CLASSE M', 12, 20, 240, 0],
    ]);
    expect(read('b-qty-first').sumMatches).toBe(true);
  });
  it('c: VAT mark first, two-digit year', () => {
    const r = read('c-vat-first');
    expect(r.items.map((i) => [i.name, i.totalCents, i.vatMark])).toEqual([
      ['CAFE MOIDO 250G', 349, '(A)'],
      ['BOLACHA MARIA 200G', 99, '(B)'],
      ['CEBOLA SACO 1KG', 125, '(A)'],
    ]);
    expect(r.date).toBe('2026-05-02');
    expect(r.sumMatches).toBe(true);
  });
  it('d: weight line above, with and without name-only lines', () => {
    const r = read('d-weight-above');
    expect(r.items.map((i) => [i.name, i.weightG, i.unitPriceCents, i.totalCents])).toEqual([
      ['MACA GALA', 750, 240, 180],
      ['BATATA', 1200, 99, 119],
      ['SABAO EM PO 2KG', null, 499, 499],
    ]);
    expect(r.sumMatches).toBe(true);
  });
  it('e: OCR noise is repaired and flagged', () => {
    const r = parseReceipt(
      fixture('e-ocr-noisy').map((l) => ({ ...l, conf: 90 })),
      TODAY,
    );
    expect(r.items.map((i) => i.totalCents)).toEqual([89, 125, 159]);
    expect(r.items.every((i) => i.flags.includes('lowConf'))).toBe(true);
    expect(r.sumMatches).toBe(true);
  });
  it('e: low OCR confidence flags a clean line', () => {
    const r = parseReceipt([{ text: 'LEITE 0,89 A', conf: 50 }, { text: 'Total 0,89' }], TODAY);
    expect(r.items[0]?.flags).toEqual(['lowConf']);
    expect(r.items[0]?.ocrConf).toBe(50);
  });
  it('f: a split line is left out, counted, and the sum does not match', () => {
    const r = read('f-misaligned');
    expect(r.items.map((i) => i.name)).toEqual(['NATAS 200ML', 'QUEIJO FATIADO 200G']);
    expect(r.items[1]?.discountCents).toBe(70);
    expect(r.unparsed).toBe(1);
    expect(r.sumMatches).toBe(false);
  });
});

describe('parseReceipt review flags (062a)', () => {
  const T = '2026-12-15' as IsoDate;
  it('does not read a volume as a price', () => {
    const r = parseReceipt([{ text: 'Agua 1,5l' }, { text: 'Total 0,00' }], T);
    expect(r.items.some((i) => i.totalCents === 151)).toBe(false);
  });
  it('keeps the price of an item that carries a volume', () => {
    const r = parseReceipt([{ text: 'Leite 1,5l 0,89 A' }, { text: 'Total 0,89' }], T);
    expect(r.items).toHaveLength(1);
    expect(r.items[0]?.totalCents).toBe(89);
    expect(r.items[0]?.flags).toEqual([]);
  });
  it('flags a weight line that fits both the item above and the item below', () => {
    const r = parseReceipt(
      [
        { text: 'LEITE 1L 2,00 A' },
        { text: '0,500 kg x 4,00 EUR/kg' },
        { text: 'BANANA 2,00 A' },
        { text: 'Total 4,00' },
      ],
      T,
    );
    expect(r.items.some((i) => i.flags.includes('checkLine'))).toBe(true);
  });
});
