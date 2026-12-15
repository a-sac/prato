export const LINE_CLASSES = [
  'item',
  'weight',
  'multi',
  'discount',
  'subtotal',
  'summary',
  'total',
  'vat',
  'payment',
  'info',
  'unknown',
] as const;
export type LineClass = (typeof LINE_CLASSES)[number];

/** One text item of a PDF page; `y` grows downward (the PDF reader flips it), `h` is the glyph height. */
export interface TextItem {
  readonly str: string;
  readonly x: number;
  readonly y: number;
  readonly h: number;
}

/** A line of receipt text, with the OCR confidence (0-100) when it comes from OCR. */
export interface ReceiptLine {
  readonly text: string;
  readonly conf?: number;
}

export type ItemFlag = 'checkLine' | 'lowConf' | 'outOfBounds';

export interface ParsedItem {
  /** Index into the lines given to `parseReceipt`. */
  readonly line: number;
  readonly name: string;
  /** Integer 1-99. */
  readonly qty: number;
  /** Grams, for a weight line (a loose product). */
  readonly weightG: number | null;
  /** Cents per unit, or per kg for a weight line. */
  readonly unitPriceCents: number;
  readonly totalCents: number;
  /** 0 up to `totalCents`. */
  readonly discountCents: number;
  readonly vatMark: string | null;
  readonly ocrConf: number | null;
  readonly flags: readonly ItemFlag[];
}

export interface ParsedReceipt {
  readonly items: readonly ParsedItem[];
  readonly date: string | null;
  readonly totalCents: number | null;
  readonly sumCents: number;
  readonly sumMatches: boolean;
  /** Item-like lines (with an amount) that were not read, plus items beyond the cap. */
  readonly unparsed: number;
  /** The first lines of the receipt. Used locally to guess the store; never sent anywhere. */
  readonly header: readonly string[];
}
