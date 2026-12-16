import { describe, expect, it } from 'vitest';
import { buildPdf, receiptDate, receiptRows } from './receipt-files.ts';

describe('synthetic receipt files (062f)', () => {
  const rows = receiptRows(
    [
      { name: 'ARROZ TESTE 1KG', price: '1,89' },
      { name: 'LEITE TESTE 1L', price: '0,89' },
    ],
    '01-02-2026',
  );

  it('totals the items and ends with payment', () => {
    expect(rows.find(([l]) => l === 'TOTAL')?.[1]).toBe('2,78');
    expect(rows.at(-1)?.[0]).toBe('MULTIBANCO');
  });

  it('writes a PDF whose xref offsets point at their objects', () => {
    const text = buildPdf(rows).toString('latin1');
    expect(text.startsWith('%PDF-1.4')).toBe(true);
    const start = Number(/startxref\n(\d+)/.exec(text)?.[1]);
    expect(text.slice(start, start + 4)).toBe('xref');
    const entries = [...text.slice(start).matchAll(/(\d{10}) 00000 n /g)].map((m) => Number(m[1]));
    expect(entries).toHaveLength(5);
    entries.forEach((o, i) => {
      expect(text.slice(o, o + 7)).toBe(`${String(i + 1)} 0 obj`);
    });
  });

  it('escapes parentheses in PDF strings', () => {
    expect(buildPdf([['A (B)']]).toString('latin1')).toContain('(A \\(B\\))');
  });

  it('dates are dd-mm-yyyy', () => {
    expect(receiptDate(new Date(2026, 11, 16, 12), 1)).toBe('15-12-2026');
  });
});
