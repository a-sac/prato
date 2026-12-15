import * as pdfjs from 'pdfjs-dist';
import PdfWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?worker';
import { linesFromTextItems, RECEIPT_BOUNDS, type TextItem } from '@prato/domain';
import {
  ExtractError,
  LIMITS,
  type ExtractContext,
  type ExtractResult,
  type ReceiptLine,
} from './types.ts';

/** PDF text first; a PDF with almost no text is a scan: render at 2x and OCR it. */
export async function extractPdf(file: File, ctx: ExtractContext): Promise<ExtractResult> {
  const port = new PdfWorker();
  const worker = pdfjs.PDFWorker.create({ port });
  const task = pdfjs.getDocument({
    data: new Uint8Array(await file.arrayBuffer()),
    worker,
    disableFontFace: true,
    enableXfa: false,
  });
  const release = () => {
    void task.destroy().catch(() => undefined);
    port.terminate();
  };
  ctx.signal.addEventListener('abort', release, { once: true });
  const checkAbort = () => {
    if (ctx.signal.aborted) throw new ExtractError('timeout');
  };
  try {
    checkAbort();
    const doc = await task.promise;
    checkAbort();
    if (doc.numPages > LIMITS.maxPages) throw new ExtractError('too-many-pages');
    const lines: ReceiptLine[] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      checkAbort();
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      const items: TextItem[] = [];
      for (const raw of content.items) {
        if (!('str' in raw)) continue;
        const it = raw as { str: string; height: number; transform: number[] };
        items.push({
          str: it.str,
          x: it.transform[4] ?? 0,
          // pdf.js y grows upward; the domain groups top-down.
          y: -(it.transform[5] ?? 0),
          h: it.height || Math.abs(it.transform[3] ?? 0),
        });
      }
      lines.push(...linesFromTextItems(items).map((text) => ({ text })));
      // Only a share of the bar: a scan continues with render (10-20) and OCR (20-100).
      ctx.onProgress({ phase: 'pdf', pct: Math.round((n / doc.numPages) * 10) });
    }
    const chars = lines.reduce((sum, l) => sum + l.text.length, 0);
    if (chars >= LIMITS.minTextChars)
      return { lines: lines.slice(0, RECEIPT_BOUNDS.maxLines), source: 'pdf-text' };

    // Scanned PDF: render each page at 2x, then OCR the canvases.
    const canvases: HTMLCanvasElement[] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      checkAbort();
      const page = await doc.getPage(n);
      // 2x, but never past the photo cap: a hostile page size must not allocate a huge canvas.
      const base = page.getViewport({ scale: 1 });
      const scale = Math.min(
        LIMITS.pdfRenderScale,
        LIMITS.maxLongSidePx / Math.max(base.width, base.height, 1),
      );
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      const c2d = canvas.getContext('2d');
      if (!c2d) throw new ExtractError('unreadable');
      await page.render({ canvas, canvasContext: c2d, viewport }).promise;
      canvases.push(canvas);
      ctx.onProgress({ phase: 'render', pct: 10 + Math.round((n / doc.numPages) * 10) });
    }
    checkAbort();
    const { ocrCanvases } = await import('./extract-image.ts');
    return { lines: await ocrCanvases(canvases, ctx, 20), source: 'ocr' };
  } finally {
    ctx.signal.removeEventListener('abort', release);
    release();
  }
}
