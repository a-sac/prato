import { LIMITS, type ReceiptLine } from './types.ts';

export interface TextItem {
  str: string;
  x: number;
  y: number;
  h: number;
}

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)] ?? 0;
};

/**
 * Group PDF text items into lines: baselines within 0.5 x the median height share a line, lines
 * go top-down (PDF y grows upward) then left-right, joined by single spaces. Bounded output.
 * Interim home of the 062a `linesFromTextItems` rule until the domain parser lands.
 */
export function linesFromTextItems(items: TextItem[]): ReceiptLine[] {
  const live = items.filter((i) => i.str.trim() !== '');
  if (live.length === 0) return [];
  const tol = 0.5 * median(live.map((i) => Math.abs(i.h)));
  const sorted = [...live].sort((a, b) => b.y - a.y || a.x - b.x);
  const rows: TextItem[][] = [];
  let anchor = Number.NaN;
  for (const it of sorted) {
    const last = rows[rows.length - 1];
    if (last && Math.abs(anchor - it.y) <= tol) last.push(it);
    else {
      rows.push([it]);
      anchor = it.y;
    }
  }
  return rows
    .slice(0, LIMITS.maxLines)
    .map((r) =>
      r
        .sort((a, b) => a.x - b.x)
        .map((i) => i.str.trim())
        .join(' ')
        .replace(/\s+/g, ' ')
        .slice(0, LIMITS.maxLineChars),
    )
    .filter((text) => text !== '')
    .map((text) => ({ text }));
}
