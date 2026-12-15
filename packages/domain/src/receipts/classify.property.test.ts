/* eslint-disable @typescript-eslint/restrict-template-expressions -- numbers build synthetic receipt lines */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { IsoDate } from '../dates';
import { classifyLine } from './classify';
import { parseReceipt } from './parse';

const RUN = { numRuns: 200, seed: 62_001 } as const;
const TODAY = '2026-12-15' as IsoDate;
const money = (c: number): string => `${Math.floor(c / 100)},${String(c % 100).padStart(2, '0')}`;
const cents = fc.integer({ min: 1, max: 9999 });

describe('receipt classification properties', () => {
  it('summary lines are never items, discounts or the payable total', () => {
    const label = fc.constantFrom('Total poupança', 'Total descontos', 'Total IVA', 'Poupança');
    fc.assert(
      fc.property(label, cents, (l, c) => {
        expect(classifyLine(`${l} ${money(c)}`)).toBe('summary');
      }),
      RUN,
    );
  });
  it('a payable total is found in each common form', () => {
    const form = fc.constantFrom(
      (a: string) => `TOTAL ${a}`,
      (a: string) => `Total a pagar ${a}`,
      (a: string) => `TOTAL EUR ${a}`,
      (a: string) => `Total: ${a} €`,
      (a: string) => `Total ..... ${a}`,
      (a: string) => `${a} TOTAL`,
    );
    fc.assert(
      fc.property(form, cents, (f, c) => {
        expect(classifyLine(f(money(c)))).toBe('total');
      }),
      RUN,
    );
  });
  it('a product starting with a discount word stays an item', () => {
    const name = fc.constantFrom(
      'DESCASCADOR',
      'OFERTA PACK IOGURTES',
      'VALE DE CAMBRA',
      'CUPAO MILHO',
    );
    fc.assert(
      fc.property(name, cents, (n, c) => {
        expect(classifyLine(`${n} ${money(c)}`)).toBe('item');
      }),
      RUN,
    );
  });
  it('a leading integer is a quantity only when qty x unit matches the total', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 2, max: 20 }),
        fc.integer({ min: 10, max: 900 }),
        fc.integer({ min: 5, max: 500 }),
        (q, unit, off) => {
          const good = parseReceipt(
            [{ text: `${q} LEITE ${money(unit)} ${money(q * unit)}` }],
            TODAY,
          );
          expect(good.items[0]).toMatchObject({ qty: q, name: 'LEITE' });
          const bad = parseReceipt(
            [{ text: `${q} LEITE ${money(unit)} ${money(q * unit + off)}` }],
            TODAY,
          );
          expect(bad.items[0]?.qty).toBe(1);
          expect(bad.items[0]?.name.startsWith(`${q} `)).toBe(true);
          expect(bad.items[0]?.flags).toContain('lowConf');
        },
      ),
      RUN,
    );
  });
  it('a weight line binds when kg x price/kg is within a cent of the item total', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 50, max: 3000 }),
        fc.integer({ min: 100, max: 3000 }),
        fc.integer({ min: -1, max: 1 }),
        (g, perKg, jitter) => {
          const total = Math.max(1, Math.round((g * perKg) / 1000) + jitter);
          const kg = `${Math.floor(g / 1000)},${String(g % 1000).padStart(3, '0')}`;
          const r = parseReceipt(
            [{ text: `BANANA ${money(total)}` }, { text: `${kg} kg x ${money(perKg)} €/kg` }],
            TODAY,
          );
          expect(r.items).toHaveLength(1);
          expect(r.items[0]?.weightG).toBe(g);
        },
      ),
      RUN,
    );
  });
});
/* eslint-enable @typescript-eslint/restrict-template-expressions -- end of synthetic line builders */
