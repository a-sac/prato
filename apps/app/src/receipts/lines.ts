import { linesFromTextItems, RECEIPT_BOUNDS, type TextItem } from '@prato/domain';
import type { ReceiptLine } from './types.ts';

// Browser-free line extraction shared by the app and the calibration script (spec 062f).

/** The pdf.js text items of a page as the domain's top-down items. */
export function textItemsOf(contentItems: readonly unknown[]): TextItem[] {
  const items: TextItem[] = [];
  for (const raw of contentItems) {
    if (typeof raw !== 'object' || raw === null || !('str' in raw)) continue;
    const it = raw as { str: string; height: number; transform: number[] };
    items.push({
      str: it.str,
      x: it.transform[4] ?? 0,
      // pdf.js y grows upward; the domain groups top-down.
      y: -(it.transform[5] ?? 0),
      h: it.height || Math.abs(it.transform[3] ?? 0),
    });
  }
  return items;
}

/** One page's text items grouped into receipt lines. */
export function pdfPageLines(contentItems: readonly unknown[]): ReceiptLine[] {
  return linesFromTextItems(textItemsOf(contentItems)).map((text) => ({ text }));
}

interface OcrData {
  blocks?: { paragraphs: { lines: { text: string; confidence: number }[] }[] }[] | null;
}

/** The normalised, bounded OCR lines (with rounded confidence) of one recognised image. */
export function ocrLinesOf(data: OcrData): ReceiptLine[] {
  const out: ReceiptLine[] = [];
  for (const block of data.blocks ?? [])
    for (const para of block.paragraphs)
      for (const line of para.lines) {
        const text = line.text.replace(/\s+/g, ' ').trim().slice(0, RECEIPT_BOUNDS.maxLineChars);
        if (text) out.push({ text, conf: Math.round(line.confidence) });
      }
  return out;
}
