import { RECEIPT_BOUNDS } from '@prato/domain';
import { createWorker, OEM } from 'tesseract.js';
import {
  ExtractError,
  LIMITS,
  type ExtractContext,
  type ExtractResult,
  type ReceiptLine,
} from './types.ts';

declare const __OCR_VERSION__: string | undefined;
/** Injected by Vite from the pinned Tesseract packages; matches the directory ocr-assets emits. */
const OCR_VERSION = typeof __OCR_VERSION__ === 'string' ? __OCR_VERSION__ : 'dev';
const OCR_DIR = `/ocr/${OCR_VERSION}`;

/** Pixels to grayscale in place (Rec. 601 luma). */
export function toGrayscale(d: Uint8ClampedArray): void {
  for (let i = 0; i < d.length; i += 4) {
    const g = Math.round(0.299 * (d[i] ?? 0) + 0.587 * (d[i + 1] ?? 0) + 0.114 * (d[i + 2] ?? 0));
    d[i] = d[i + 1] = d[i + 2] = g;
  }
}

/** Fit the long side to the limit, never upscaling. */
export function fitSize(w: number, h: number, max: number = LIMITS.maxLongSidePx) {
  const k = Math.min(1, max / Math.max(w, h));
  return { width: Math.max(1, Math.round(w * k)), height: Math.max(1, Math.round(h * k)) };
}

/** Read the lines (with confidence) of already-rendered canvases; one worker, always terminated. */
export async function ocrCanvases(
  canvases: HTMLCanvasElement[],
  ctx: ExtractContext,
  fromPct = 0,
): Promise<ReceiptLine[]> {
  const base = `${location.origin}${OCR_DIR}`;
  let current = 0;
  let worker: Awaited<ReturnType<typeof createWorker>> | undefined;
  let stopped = false;
  const stop = () => {
    if (stopped || !worker) return;
    stopped = true;
    void worker.terminate().catch(() => undefined);
  };
  const checkAbort = () => {
    if (ctx.signal.aborted) throw new ExtractError('timeout');
  };
  ctx.signal.addEventListener('abort', stop, { once: true });
  try {
    checkAbort();
    worker = await createWorker('por', OEM.LSTM_ONLY, {
      workerPath: `${base}/worker.min.js`,
      corePath: base,
      langPath: base,
      workerBlobURL: false,
      cacheMethod: 'none',
      logger: (m) => {
        if (m.status === 'recognizing text') {
          const span = 100 - fromPct;
          ctx.onProgress({
            phase: 'ocr',
            pct: Math.round(fromPct + ((current + m.progress) / canvases.length) * span),
          });
        }
      },
    });
    // The signal may have fired while the worker was loading: nothing was listening yet to stop it.
    checkAbort();
    const out: ReceiptLine[] = [];
    for (const canvas of canvases) {
      checkAbort();
      const { data } = await worker.recognize(canvas, {}, { blocks: true });
      for (const block of data.blocks ?? [])
        for (const para of block.paragraphs)
          for (const line of para.lines) {
            const text = line.text
              .replace(/\s+/g, ' ')
              .trim()
              .slice(0, RECEIPT_BOUNDS.maxLineChars);
            if (text) out.push({ text, conf: Math.round(line.confidence) });
          }
      current++;
    }
    return out.slice(0, RECEIPT_BOUNDS.maxLines);
  } finally {
    ctx.signal.removeEventListener('abort', stop);
    stop();
    // Free the pixels: a 2,000 px canvas is the peak of the read.
    for (const c of canvases) {
      c.width = 0;
      c.height = 0;
    }
  }
}

/** A photo: EXIF-oriented, long side <= 2,000 px, grayscale, then OCR. */
export async function extractImage(file: File, ctx: ExtractContext): Promise<ExtractResult> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    throw new ExtractError('unreadable');
  }
  const { width, height } = fitSize(bitmap.width, bitmap.height);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const c2d = canvas.getContext('2d', { willReadFrequently: true });
  if (!c2d) {
    bitmap.close();
    throw new ExtractError('unreadable');
  }
  c2d.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  const px = c2d.getImageData(0, 0, width, height);
  toGrayscale(px.data);
  c2d.putImageData(px, 0, 0);
  return { lines: await ocrCanvases([canvas], ctx), source: 'ocr' };
}
