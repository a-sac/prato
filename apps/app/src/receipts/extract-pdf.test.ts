import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExtractContext } from './types.ts';

const m = vi.hoisted(() => ({
  getDocument: vi.fn(),
  create: vi.fn(),
  terminate: vi.fn(),
  destroy: vi.fn(),
  ocr: vi.fn(),
}));
vi.mock('pdfjs-dist', () => ({
  getDocument: m.getDocument,
  PDFWorker: { create: m.create },
}));
vi.mock('pdfjs-dist/build/pdf.worker.min.mjs?worker', () => ({
  default: class {
    terminate = m.terminate;
  },
}));
vi.mock('./extract-image.ts', () => ({ ocrCanvases: m.ocr }));

import { extractPdf } from './extract-pdf.ts';

const ctx = (): ExtractContext => ({ signal: new AbortController().signal, onProgress: vi.fn() });
const pdf = () => new File([new Uint8Array([1, 2, 3])], 'r.pdf', { type: 'application/pdf' });

const doc = (pages: { items: { str: string; y: number; x?: number }[] }[]) => ({
  numPages: pages.length,
  getPage: (n: number) =>
    Promise.resolve({
      getTextContent: () =>
        Promise.resolve({
          items: pages[n - 1]?.items.map((i) => ({
            str: i.str,
            height: 10,
            transform: [1, 0, 0, 10, i.x ?? 0, i.y],
          })),
        }),
      getViewport: () => ({ width: 100.7, height: 200.2 }),
      render: () => ({ promise: Promise.resolve() }),
    }),
});

beforeEach(() => {
  for (const f of Object.values(m)) f.mockReset();
  m.destroy.mockResolvedValue(undefined);
  m.create.mockReturnValue({});
});

describe('extractPdf (AC10)', () => {
  it('reads text with eval-free hardened options and releases the worker', async () => {
    m.getDocument.mockReturnValue({
      promise: Promise.resolve(
        doc([
          {
            items: [
              { str: 'LEITE MEIO GORDO 1L', y: 100 },
              { str: '1,89', y: 100, x: 200 },
            ],
          },
        ]),
      ),
      destroy: m.destroy,
    });
    const res = await extractPdf(pdf(), ctx());
    expect(res.source).toBe('pdf-text');
    expect(res.lines).toEqual([{ text: 'LEITE MEIO GORDO 1L 1,89' }]);
    expect(m.getDocument.mock.calls[0]?.[0]).toMatchObject({ disableFontFace: true });
    expect(m.destroy).toHaveBeenCalled();
    expect(m.terminate).toHaveBeenCalled();
    expect(m.ocr).not.toHaveBeenCalled();
  });

  it('orders lines top-down from pdf.js upward y', async () => {
    m.getDocument.mockReturnValue({
      promise: Promise.resolve(
        doc([
          {
            items: [
              { str: 'TOTAL 5,00 EUR', y: 80 },
              { str: 'LEITE MEIO GORDO 1,89', y: 100 },
            ],
          },
        ]),
      ),
      destroy: m.destroy,
    });
    const res = await extractPdf(pdf(), ctx());
    expect(res.lines.map((l) => l.text)).toEqual(['LEITE MEIO GORDO 1,89', 'TOTAL 5,00 EUR']);
  });

  it('rejects more than 5 pages', async () => {
    m.getDocument.mockReturnValue({
      promise: Promise.resolve(doc(Array.from({ length: 6 }, () => ({ items: [] })))),
      destroy: m.destroy,
    });
    await expect(extractPdf(pdf(), ctx())).rejects.toMatchObject({ code: 'too-many-pages' });
    expect(m.terminate).toHaveBeenCalled();
  });

  it('OCRs a scanned PDF (under 20 text chars) rendered at 2x', async () => {
    m.getDocument.mockReturnValue({
      promise: Promise.resolve(doc([{ items: [{ str: 'x', y: 1 }] }])),
      destroy: m.destroy,
    });
    m.ocr.mockResolvedValue([{ text: 'LEITE 1,89', conf: 90 }]);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
      {} as CanvasRenderingContext2D,
    );
    const c = ctx();
    const res = await extractPdf(pdf(), c);
    const pcts = (c.onProgress as ReturnType<typeof vi.fn>).mock.calls.map(
      (call) => (call[0] as { pct: number }).pct,
    );
    expect(pcts).toEqual([...pcts].sort((a, b) => a - b));
    expect(Math.max(...pcts)).toBeLessThanOrEqual(20);
    expect(res).toEqual({ lines: [{ text: 'LEITE 1,89', conf: 90 }], source: 'ocr' });
    expect(m.ocr).toHaveBeenCalledTimes(1);
    vi.restoreAllMocks();
  });

  it('caps the rendered long side at 2,000 px for an oversized page', async () => {
    const scales: number[] = [];
    m.getDocument.mockReturnValue({
      promise: Promise.resolve({
        numPages: 1,
        getPage: () =>
          Promise.resolve({
            getTextContent: () => Promise.resolve({ items: [] }),
            getViewport: ({ scale }: { scale: number }) => {
              scales.push(scale);
              return { width: 5000 * scale, height: 3000 * scale };
            },
            render: () => ({ promise: Promise.resolve() }),
          }),
      }),
      destroy: m.destroy,
    });
    m.ocr.mockResolvedValue([]);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
      {} as CanvasRenderingContext2D,
    );
    await extractPdf(pdf(), ctx());
    const canvases = m.ocr.mock.calls[0]?.[0] as HTMLCanvasElement[];
    expect(scales).toEqual([1, 0.4]);
    expect(canvases[0]?.width).toBeLessThanOrEqual(2000);
    vi.restoreAllMocks();
  });

  it('stops with a timeout when the signal is already aborted', async () => {
    const ac = new AbortController();
    ac.abort();
    m.getDocument.mockReturnValue({
      promise: Promise.resolve(doc([{ items: [] }])),
      destroy: m.destroy,
    });
    await expect(
      extractPdf(pdf(), { signal: ac.signal, onProgress: vi.fn() }),
    ).rejects.toMatchObject({ code: 'timeout' });
    expect(m.terminate).toHaveBeenCalled();
  });
});
