import { RECEIPT_BOUNDS } from './bounds';
import type { TextItem } from './types';

function median(xs: readonly number[]): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 === 1 ? (s[mid] ?? 0) : ((s[mid - 1] ?? 0) + (s[mid] ?? 0)) / 2;
}

const clean = (s: string): string =>
  s
    .replace(/[\p{C}\p{Zl}\p{Zp}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Groups PDF text items into lines: items whose baselines differ by at most half the median glyph
 * height share a line; lines run top-down and each reads left to right. Order of `items` does not matter.
 */
export function linesFromTextItems(items: readonly TextItem[]): string[] {
  const usable = items
    .filter((i) => Number.isFinite(i.x) && Number.isFinite(i.y) && clean(i.str).length > 0)
    .map((i) => ({
      str: clean(i.str),
      x: i.x,
      y: i.y,
      h: Number.isFinite(i.h) ? Math.abs(i.h) : 0,
    }))
    .sort(
      (a, b) => a.y - b.y || a.x - b.x || (a.str < b.str ? -1 : a.str > b.str ? 1 : 0) || a.h - b.h,
    )
    .slice(0, RECEIPT_BOUNDS.maxTextItems);
  const tol = 0.5 * median(usable.map((i) => i.h).filter((h) => h > 0));
  const groups: (typeof usable)[] = [];
  let ref = Number.NaN;
  for (const it of usable) {
    const last = groups[groups.length - 1];
    if (last && it.y - ref <= tol) last.push(it);
    else {
      groups.push([it]);
      ref = it.y;
    }
  }
  return groups.slice(0, RECEIPT_BOUNDS.maxLines).map((g) =>
    g
      .sort((a, b) => a.x - b.x || (a.str < b.str ? -1 : a.str > b.str ? 1 : 0))
      .map((i) => i.str)
      .join(' ')
      .slice(0, RECEIPT_BOUNDS.maxLineChars),
  );
}
