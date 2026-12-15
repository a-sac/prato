import { describe, expect, it } from 'vitest';
import type { IsoDate } from '../dates';
import { parseAmount } from './amount';
import { classifyLine } from './classify';
import { findReceiptDate, parseReceipt } from './parse';
import { linesFromTextItems } from './pdf-lines';
import type { LineClass } from './types';

const TODAY = '2026-12-15' as IsoDate;
describe('parseAmount (AC1)', () => {
  it.each([
    ['1,89', 189],
    ['1.89', 189],
    ['1.234,56', 123_456],
    ['0,89€', 89],
    ['0,89 EUR', 89],
    ['-0,50', -50],
    ['0,50-', -50],
    ['0,00', 0],
  ])('reads %s', (token, cents) => {
    expect(parseAmount(token)).toEqual({ value: cents, repaired: false });
  });
  it.each(['', 'abc', '1', '1,5', '1,234', '--1,00', '-1,00-', '12.3.4', 'S', '€'])(
    'refuses %s',
    (t) => {
      expect(parseAmount(t)).toBeNull();
    },
  );
  it('repairs OCR look-alikes and marks them', () => {
    expect(parseAmount('O,B9')).toEqual({ value: 89, repaired: true });
    expect(parseAmount('l,2S')).toEqual({ value: 125, repaired: true });
    expect(parseAmount('1,8|')).toEqual({ value: 181, repaired: true });
    expect(parseAmount('SOL,99')).toBeNull();
    expect(parseAmount('1,5l')).toBeNull();
    expect(parseAmount('0,75l')).toBeNull();
  });
  it('reads kg in thousandths', () => {
    expect(parseAmount('0,532', 'milli')).toEqual({ value: 532, repaired: false });
    expect(parseAmount('2', 'milli')?.value).toBe(2000);
    expect(parseAmount('1,2', 'milli')?.value).toBe(1200);
  });
  it('round-trips Intl pt-PT and leaves clean numerics unrepaired', () => {
    const f = new Intl.NumberFormat('pt-PT', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
    for (const cents of [1, 99, 100, 123_456, 99_999_999]) {
      expect(parseAmount(f.format(cents / 100))).toEqual({ value: cents, repaired: false });
    }
  });
});

describe('linesFromTextItems (AC2)', () => {
  const items = [
    { str: '1,89', x: 200, y: 10.2, h: 10 },
    { str: 'LEITE', x: 10, y: 10, h: 10 },
    { str: 'PAO', x: 10, y: 30, h: 10 },
    { str: '0,99', x: 200, y: 29, h: 10 },
  ];
  it('groups by baseline and orders top-down, left-right', () => {
    expect(linesFromTextItems(items)).toEqual(['LEITE 1,89', 'PAO 0,99']);
    expect(linesFromTextItems([...items].reverse())).toEqual(['LEITE 1,89', 'PAO 0,99']);
  });
  it('caps lines and length', () => {
    const many = Array.from({ length: 500 }, (_, i) => ({
      str: 'x'.repeat(300),
      x: 0,
      y: i * 20,
      h: 10,
    }));
    const out = linesFromTextItems(many);
    expect(out).toHaveLength(400);
    expect(out[0]).toHaveLength(200);
  });
});

describe('classifyLine (AC3)', () => {
  const cases: [string, LineClass][] = [
    ['Total a pagar 7,71', 'total'],
    ['TOTAL 7,71 EUR', 'total'],
    ['A pagar 7,71', 'total'],
    ['Subtotal 7,71', 'subtotal'],
    ['Total: 7,71', 'total'],
    ['TOTAL EUR 7,71', 'total'],
    ['Total a pagar: 7,71 €', 'total'],
    ['Total ........ 7,71', 'total'],
    ['7,71 TOTAL', 'total'],
    ['Total € 7,71', 'total'],
    ['Total poupança 0,50', 'summary'],
    ['Total descontos 0,50', 'summary'],
    ['Total IVA 1,44', 'summary'],
    ['Poupança 0,50', 'summary'],
    ['Poupança -0,50', 'discount'],
    ['DESCASCADOR 3,99', 'item'],
    ['OFERTA PACK IOGURTES 1,99', 'item'],
    ['VALE DE CAMBRA 3,99', 'item'],
    ['Desconto imediato -0,30', 'discount'],
    ['IVA 23% 2,39 0,55', 'vat'],
    ['Incidência 10,00', 'vat'],
    ['6% 1,00 0,06', 'vat'],
    ['Multibanco 7,71', 'payment'],
    ['Troco 4,27', 'payment'],
    ['Desconto -0,30', 'discount'],
    ['Cupão 1,00', 'discount'],
    ['Poupança cartão -0,20', 'discount'],
    ['NIF 999999990', 'info'],
    ['Obrigado pela sua visita', 'info'],
    ['2 x 0,89', 'multi'],
    ['3×1,10 3,30 A', 'multi'],
    ['0,532 kg x 1,99 EUR/kg', 'weight'],
    ['0,532 kg x 1,99 €/kg 1,06 A', 'weight'],
    ['LEITE UHT 1L 0,89 A', 'item'],
    ['LEITE UHT 1L 0,89 (A)', 'item'],
    ['LEITE UHT 1L 0,89 6%', 'item'],
    ['LEITE UHT 1L A 0,89', 'item'],
    ['2 LEITE 0,89 1,78', 'item'],
    ['CAIXA DE OVOS 12UN 2,59', 'item'],
    ['BASE PARA PIZZA 1,99', 'item'],
    ['Total de artigos 5', 'unknown'],
    ['TOTAL 0% GREGO 500G 2,49 A', 'item'],
    ['Total 0% Iogurte Grego 1,99', 'item'],
    ['QUEIJO VALE DE CAMBRA 3,99 A', 'item'],
    ['SUMO VISA 1,99', 'item'],
    ['QUEIJO MB 1,99', 'item'],
    ['2 IOGURTE 0,50 1,00 13%', 'item'],
    ['2 x 1,29 2,58 13%', 'multi'],
    ['0,520 kg x 4,99 €/kg 2,59 13%', 'weight'],
    ['Rua Inventada 1', 'unknown'],
    ['', 'unknown'],
  ];
  it.each(cases)('%s -> %s', (text, cls) => {
    expect(classifyLine(text)).toBe(cls);
  });
});

describe('findReceiptDate (AC5)', () => {
  const d = (t: string) => findReceiptDate([{ text: t }], TODAY);
  it('reads the accepted formats', () => {
    expect(d('12-03-2026 18:42')).toBe('2026-03-12');
    expect(d('12/03/2026')).toBe('2026-03-12');
    expect(d('12.03.2026')).toBe('2026-03-12');
    expect(d('2026-03-12')).toBe('2026-03-12');
    expect(d('12-03-26')).toBe('2026-03-12');
  });
  it('refuses impossible, future and old dates', () => {
    expect(d('31/02/2026')).toBeNull();
    expect(d('16/12/2026')).toBeNull();
    expect(d('14/12/2024')).toBeNull();
    expect(d('15/12/2026')).toBe('2026-12-15');
    expect(d('15/12/2024')).toBe('2024-12-15');
  });
  it('takes the first valid date', () => {
    expect(
      findReceiptDate([{ text: '99/99/2026' }, { text: '01-02-2026 03-04-2026' }], TODAY),
    ).toBe('2026-02-01');
  });
});

describe('parseReceipt rules', () => {
  it('keeps items after a product named like a keyword', () => {
    const r = parseReceipt(
      [
        { text: 'TOTAL 0% GREGO 500G 2,49 A' },
        { text: 'QUEIJO VALE DE CAMBRA 3,99 A' },
        { text: 'ARROZ 1,00 A' },
        { text: 'Total 7,48' },
      ],
      TODAY,
    );
    expect(r.items.map((i) => i.name)).toEqual([
      'TOTAL 0% GREGO 500G',
      'QUEIJO VALE DE CAMBRA',
      'ARROZ',
    ]);
    expect(r.items[2]?.discountCents).toBe(0);
    expect(r.sumMatches).toBe(true);
  });
  it('keeps a leading number without a unit price in the name and flags it', () => {
    const r = parseReceipt([{ text: '7 AGUA 1,00' }], TODAY);
    expect(r.items[0]).toMatchObject({ name: '7 AGUA', qty: 1, flags: ['lowConf'] });
  });
  it('reads a leading quantity only when qty x unit matches the total', () => {
    const ok = parseReceipt([{ text: '2 LEITE 0,89 1,78' }, { text: '2 LEITE 0,89 1,79' }], TODAY);
    expect(ok.items.map((i) => [i.name, i.qty, i.flags])).toEqual([
      ['LEITE', 2, []],
      ['LEITE', 2, []],
    ]);
    const bad = parseReceipt([{ text: '2 LEITE 0,89 1,90' }], TODAY);
    expect(bad.items[0]).toMatchObject({ name: '2 LEITE', qty: 1, totalCents: 190 });
    expect(bad.items[0]?.flags).toEqual(['lowConf']);
  });
  it('binds a weight line within a cent of the item total', () => {
    // 0,456 kg x 2,99 = 1,36344 -> 1,36; the till printed 1,37.
    const r = parseReceipt(
      [{ text: 'BANANA 1,37' }, { text: '0,456 kg x 2,99 €/kg' }, { text: 'Total 1,37' }],
      TODAY,
    );
    expect(r.items).toHaveLength(1);
    expect(r.items[0]).toMatchObject({ weightG: 456, unitPriceCents: 299, qty: 1, flags: [] });
    expect(r.unparsed).toBe(0);
  });
  it('flags the item when a weight line cannot be bound', () => {
    const r = parseReceipt(
      [{ text: 'BANANA 3,00' }, { text: '0,456 kg x 2,99 €/kg' }, { text: 'Total 3,00' }],
      TODAY,
    );
    expect(r.items[0]?.weightG).toBeNull();
    expect(r.items[0]?.flags).toContain('checkLine');
    expect(r.unparsed).toBe(1);
  });
  it('ignores summary lines and does not take them as items or discounts', () => {
    const r = parseReceipt(
      [
        { text: 'ARROZ 2,00' },
        { text: 'Total poupança 0,50' },
        { text: 'Total descontos 0,50' },
        { text: 'Total IVA 0,12' },
        { text: 'Poupança 0,50' },
        { text: 'Total 2,00' },
      ],
      TODAY,
    );
    expect(r.items.map((i) => i.name)).toEqual(['ARROZ']);
    expect(r.items[0]?.discountCents).toBe(0);
    expect(r.totalCents).toBe(200);
    expect(r.sumMatches).toBe(true);
  });
  it('keeps products that start with a discount keyword as items', () => {
    const r = parseReceipt(
      [{ text: 'DESCASCADOR 3,99' }, { text: 'OFERTA PACK IOGURTES 1,99' }, { text: 'Total 5,98' }],
      TODAY,
    );
    expect(r.items.map((i) => i.name)).toEqual(['DESCASCADOR', 'OFERTA PACK IOGURTES']);
    expect(r.sumMatches).toBe(true);
  });
  it('reads nothing after the first total', () => {
    const r = parseReceipt(
      [
        { text: 'ARROZ 1,00' },
        { text: 'Total 1,00' },
        { text: 'FEIJAO 2,00' },
        { text: 'Total 3,00' },
      ],
      TODAY,
    );
    expect(r.items.map((i) => i.name)).toEqual(['ARROZ']);
    expect(r.totalCents).toBe(100);
  });
  it('flags checkLine and outOfBounds', () => {
    const r = parseReceipt(
      [
        { text: 'LEITE 1,80' },
        { text: '2 x 0,89 1,80' },
        { text: 'OURO 2.000,00' },
        { text: 'ZERO 0,00' },
      ],
      TODAY,
    );
    expect(r.items[0]?.flags).toEqual(['checkLine']);
    expect(r.items[1]?.flags).toEqual(['outOfBounds']);
    expect(r.items[2]?.flags).toEqual(['outOfBounds']);
  });
  it('treats a discount after a subtotal as receipt-level', () => {
    const r = parseReceipt(
      [
        { text: 'ARROZ 2,00' },
        { text: 'Subtotal 2,00' },
        { text: 'Desconto -0,50' },
        { text: 'Total 1,50' },
      ],
      TODAY,
    );
    expect(r.items[0]?.discountCents).toBe(0);
    expect(r.sumCents).toBe(150);
    expect(r.sumMatches).toBe(true);
  });
  it('caps items at 100 and counts the rest as unparsed', () => {
    const lines = Array.from({ length: 120 }, (_, i) => ({
      text: `ITEM ${String.fromCharCode(65 + (i % 26))} 1,00`,
    }));
    const r = parseReceipt(lines, TODAY);
    expect(r.items).toHaveLength(100);
    expect(r.unparsed).toBe(20);
  });
  it('has no total: sumMatches false', () => {
    const r = parseReceipt([{ text: 'ARROZ 1,00' }], TODAY);
    expect(r.totalCents).toBeNull();
    expect(r.sumMatches).toBe(false);
  });
});
