import { PRICE_BOUNDS } from './bounds';

export type DisplayRange =
  { readonly low: number; readonly high: number } | { readonly approx: number };

function stepFor(cents: number): number {
  return cents < 1000 ? 10 : cents < 5000 ? 50 : 100;
}

/**
 * A range for people: rounded outward (low down, high up) to 10 cents under 10 €, 50 cents under
 * 50 €, else 1 €. A range that collapses is shown as an approximation. Never to the cent above 10 €.
 */
export function displayRange(low: number, high: number): DisplayRange {
  const lo = Math.max(0, Math.min(low, high));
  const hi = Math.max(0, Math.max(low, high));
  const step = stepFor(hi);
  const l = Math.floor(lo / step) * step;
  const h = Math.ceil(hi / step) * step;
  return l === h ? { approx: h } : { low: l, high: h };
}

const EURO = /^\s*(\d{1,4})(?:[.,](\d{1,2}))?\s*€?\s*$/;

/** "1,89", "1.89", "1", "0,5", optional "€" → integer cents, or `null`. */
export function parseEuroCents(text: string): number | null {
  const m = EURO.exec(text);
  if (!m) return null;
  const cents = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0') || '0');
  const { min, max } = PRICE_BOUNDS.priceCents;
  return cents >= min && cents <= max ? cents : null;
}
