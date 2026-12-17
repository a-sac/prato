import {
  ExtractError,
  LIMITS,
  type ExtractContext,
  type ExtractProgress,
  type ExtractResult,
} from './types.ts';

export type { ExtractProgress, ExtractResult, ReceiptLine } from './types.ts';
export { ExtractError } from './types.ts';

const isPdf = (f: File) => f.type === 'application/pdf';
const isImage = (f: File) => f.type.startsWith('image/');

/**
 * Read a receipt file on this device (spec 062d, AC10). PDF text first (pdf.js), OCR (Tesseract.js)
 * only for photos and scanned PDFs. Both libraries are dynamic imports: they are never in the first
 * render. The file and its text are returned to the caller and kept nowhere else.
 */
export async function extractReceipt(
  file: File,
  onProgress: (p: ExtractProgress) => void = () => undefined,
  timeoutMs: number = LIMITS.timeoutMs,
): Promise<ExtractResult> {
  if (!isPdf(file) && !isImage(file)) throw new ExtractError('not-supported');
  if (file.size > LIMITS.maxBytes) throw new ExtractError('too-large');

  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, timeoutMs);
  const ctx: ExtractContext = { signal: controller.signal, onProgress };
  const aborted = new Promise<never>((_, reject) => {
    controller.signal.addEventListener('abort', () => {
      reject(new ExtractError('timeout'));
    });
  });
  // The race may leave the loser pending: swallow its late rejection.
  const work = (async () => {
    if (isPdf(file)) return (await import('./extract-pdf.ts')).extractPdf(file, ctx);
    return (await import('./extract-image.ts')).extractImage(file, ctx);
  })();
  work.catch(() => undefined);
  try {
    return await Promise.race([work, aborted]);
  } catch (e) {
    if (e instanceof ExtractError) throw e;
    throw new ExtractError('unreadable');
  } finally {
    clearTimeout(timer);
    // Release the worker and any canvas even when the race was won by the timer.
    controller.abort();
  }
}
