import type { CensoredValue } from '@prato/domain';

export type Cell = string | number | boolean | Date | null;
export type Grid = readonly (readonly Cell[])[];

export type ParsedCell =
  | { readonly value: number | null; readonly censored?: CensoredValue }
  | { readonly error: 'badCell' };

const NUMBER = /^\d+([.,]\d+)?$/;
const LESS_THAN = /^<\s*(\d+(?:[.,]\d+)?)$/;
const UNKNOWN = new Set(['', '-', '–', '—', 'nd', 'n.d.', 'na']);
const TRACE = new Set(['traces', 'trace', 'tr', 'vestígios']);
const BAD: ParsedCell = { error: 'badCell' };

const toNumber = (s: string): number => Number(s.replace(',', '.'));

/** One spreadsheet cell to a value. Unknown is `null`, never 0; anything unlisted is an error. */
export function parseCell(cell: unknown): ParsedCell {
  if (cell === null || cell === undefined) return { value: null };
  if (typeof cell === 'number')
    return Number.isFinite(cell) && cell >= 0 ? { value: cell + 0 } : BAD;
  if (typeof cell !== 'string') return BAD;
  const s = cell.trim().toLowerCase();
  if (UNKNOWN.has(s)) return { value: null };
  if (NUMBER.test(s)) return { value: toNumber(s) };
  if (TRACE.has(s)) return { value: 0, censored: 'trace' };
  const lt = LESS_THAN.exec(s);
  if (lt?.[1] !== undefined) return { value: 0, censored: { lt: toNumber(lt[1]) } };
  return BAD;
}

/** Runs of whitespace and `/` become one space, then trim. */
export function normaliseHeader(s: string): string {
  return s.replace(/[\s/]+/g, ' ').trim();
}

/** Collapse whitespace (Ciqual names contain line breaks), then trim. */
export function cleanSourceName(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}
