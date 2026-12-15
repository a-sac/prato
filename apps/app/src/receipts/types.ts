/** A receipt line as read on the device (feeds the domain parser's `{ text, conf? }`). */
export interface ReceiptLine {
  text: string;
  /** OCR confidence 0-100; absent for PDF text. */
  conf?: number;
}

export type ExtractSource = 'pdf-text' | 'ocr';

export interface ExtractResult {
  lines: ReceiptLine[];
  source: ExtractSource;
}

export type ExtractPhase = 'pdf' | 'render' | 'ocr';

export interface ExtractProgress {
  phase: ExtractPhase;
  /** 0-100 over the whole read. */
  pct: number;
}

export type ExtractErrorCode =
  'not-supported' | 'too-large' | 'too-many-pages' | 'unreadable' | 'timeout';

/** The screen (062e) maps each code to a catalog string; the message is never shown. */
export class ExtractError extends Error {
  readonly code: ExtractErrorCode;
  constructor(code: ExtractErrorCode) {
    super(code);
    this.name = 'ExtractError';
    this.code = code;
  }
}

export interface ExtractContext {
  signal: AbortSignal;
  onProgress: (p: ExtractProgress) => void;
}

export const LIMITS = {
  maxBytes: 10 * 1024 * 1024,
  maxPages: 5,
  maxLongSidePx: 2000,
  pdfRenderScale: 2,
  minTextChars: 20,
  timeoutMs: 60_000,
  maxLines: 400,
  maxLineChars: 200,
} as const;
