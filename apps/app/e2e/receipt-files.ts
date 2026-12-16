/**
 * Synthetic receipt files for the 062f e2e (no dependency, no real receipt): a minimal text PDF
 * written by hand, and the rows a photo of the same receipt shows. The store, NIF and products
 * are invented.
 */

/** Strings that must never appear in any request body: header, info and payment lines. */
export const NON_ITEM_MARKERS = ['LOJA EXEMPLO', '999999990', 'MULTIBANCO', 'FATURA SIMPLIFICADA'];

export interface SyntheticItem {
  name: string;
  price: string;
}

export type ReceiptRow = [left: string, right?: string];

/** `dd-mm-yyyy` of `now` minus `daysAgo` days (inside the parser's two-year window). */
export function receiptDate(now: Date, daysAgo = 1): string {
  const d = new Date(now.getTime() - daysAgo * 86_400_000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getDate())}-${p(d.getMonth() + 1)}-${String(d.getFullYear())}`;
}

/** Receipt rows top to bottom: header, items, total, payment. */
export function receiptRows(items: SyntheticItem[], date: string): ReceiptRow[] {
  const cents = items.map((i) => Math.round(Number(i.price.replace(',', '.')) * 100));
  const total = (cents.reduce((a, b) => a + b, 0) / 100).toFixed(2).replace('.', ',');
  return [
    ['LOJA EXEMPLO'],
    ['NIF 999999990'],
    ['FATURA SIMPLIFICADA FS 2026/1'],
    [`Data: ${date}`],
    ...items.map((i): ReceiptRow => [i.name, `${i.price} A`]),
    ['TOTAL', total],
    ['MULTIBANCO', total],
  ];
}

const esc = (s: string) => s.replace(/[\\()]/g, (c) => `\\${c}`);

/** A one-page PDF with Helvetica text: names at x = 40, amounts at x = 320 on the same baseline. */
export function buildPdf(rows: ReceiptRow[]): Buffer {
  const ops: string[] = [];
  rows.forEach(([left, right], i) => {
    const y = 780 - i * 20;
    ops.push(`BT /F1 12 Tf 40 ${String(y)} Td (${esc(left)}) Tj ET`);
    if (right) ops.push(`BT /F1 12 Tf 320 ${String(y)} Td (${esc(right)}) Tj ET`);
  });
  const stream = ops.join('\n');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${String(Buffer.byteLength(stream))} >>\nstream\n${stream}\nendstream`,
  ];
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(Buffer.byteLength(out));
    out += `${String(i + 1)} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${String(objects.length + 1)}\n0000000000 65535 f \n`;
  for (const o of offsets) out += `${String(o).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${String(objects.length + 1)} /Root 1 0 R >>\nstartxref\n${String(xref)}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

/** Draws the rows on a canvas in the page it runs in and returns the PNG as base64. */
export function drawReceiptPng(rows: ReceiptRow[]): string {
  const w = 1000;
  const lineH = 56;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = 80 + rows.length * lineH;
  const g = c.getContext('2d');
  if (!g) throw new Error('no canvas');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = '#000';
  g.font = '34px "Courier New", monospace';
  rows.forEach(([left, right], i) => {
    const y = 70 + i * lineH;
    g.textAlign = 'left';
    g.fillText(left, 40, y);
    if (right) {
      g.textAlign = 'right';
      g.fillText(right, w - 40, y);
    }
  });
  return c.toDataURL('image/png').split(',')[1] ?? '';
}
