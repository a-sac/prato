import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fitSize, toGrayscale } from './extract-image.ts';
import { ExtractError, extractReceipt } from './extract.ts';
import type { ExtractContext } from './types.ts';

const pdfImpl = vi.hoisted(() => ({ fn: vi.fn() }));
const imgImpl = vi.hoisted(() => ({ fn: vi.fn() }));
vi.mock('tesseract.js', () => ({ createWorker: vi.fn(), OEM: { LSTM_ONLY: 1 } }));
vi.mock('./extract-pdf.ts', () => ({
  extractPdf: (f: File, c: ExtractContext) => pdfImpl.fn(f, c) as unknown,
}));
vi.mock('./extract-image.ts', async (orig) => ({
  ...(await orig<typeof import('./extract-image.ts')>()),
  extractImage: (f: File, c: ExtractContext) => imgImpl.fn(f, c) as unknown,
}));

const file = (type: string, size = 10) => {
  const f = new File(['x'], 'r', { type });
  Object.defineProperty(f, 'size', { value: size });
  return f;
};

describe('extractReceipt (AC10)', () => {
  beforeEach(() => {
    pdfImpl.fn.mockReset();
    imgImpl.fn.mockReset();
  });
  afterEach(() => vi.useRealTimers());

  it('rejects other types and files over 10 MB without loading a library', async () => {
    await expect(extractReceipt(file('text/plain'))).rejects.toMatchObject({
      code: 'not-supported',
    });
    await expect(
      extractReceipt(file('application/pdf', 10 * 1024 * 1024 + 1)),
    ).rejects.toMatchObject({
      code: 'too-large',
    });
    await expect(extractReceipt(file('image/jpeg', 11 * 1024 * 1024))).rejects.toMatchObject({
      code: 'too-large',
    });
    expect(pdfImpl.fn).not.toHaveBeenCalled();
    expect(imgImpl.fn).not.toHaveBeenCalled();
  });

  it('routes PDFs and images to their extractor and passes progress through', async () => {
    pdfImpl.fn.mockImplementation((_f: File, c: ExtractContext) => {
      c.onProgress({ phase: 'pdf', pct: 100 });
      return Promise.resolve({ lines: [{ text: 'a' }], source: 'pdf-text' });
    });
    imgImpl.fn.mockResolvedValue({ lines: [{ text: 'b', conf: 90 }], source: 'ocr' });
    const onProgress = vi.fn();
    expect((await extractReceipt(file('application/pdf'), onProgress)).source).toBe('pdf-text');
    expect(onProgress).toHaveBeenCalledWith({ phase: 'pdf', pct: 100 });
    expect((await extractReceipt(file('image/png'))).source).toBe('ocr');
  });

  it('times out, aborting the extractor so it can terminate its worker', async () => {
    let signal: AbortSignal | undefined;
    imgImpl.fn.mockImplementation((_f: File, c: ExtractContext) => {
      signal = c.signal;
      return new Promise(() => undefined);
    });
    const res = extractReceipt(file('image/png'), undefined, 20);
    await expect(res).rejects.toMatchObject({ code: 'timeout' });
    expect(signal?.aborted).toBe(true);
  });

  it('aborts the extractor after a normal read too, and maps unknown failures to unreadable', async () => {
    let signal: AbortSignal | undefined;
    imgImpl.fn.mockImplementation((_f: File, c: ExtractContext) => {
      signal = c.signal;
      return Promise.reject(new Error('boom'));
    });
    const err = await extractReceipt(file('image/png')).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ExtractError);
    expect((err as ExtractError).code).toBe('unreadable');
    expect(signal?.aborted).toBe(true);
  });

  it('keeps ExtractError codes thrown by extractors', async () => {
    pdfImpl.fn.mockRejectedValue(new ExtractError('too-many-pages'));
    await expect(extractReceipt(file('application/pdf'))).rejects.toMatchObject({
      code: 'too-many-pages',
    });
  });
});

describe('image helpers', () => {
  it('fits the long side to 2,000 px and never upscales', () => {
    expect(fitSize(4000, 3000)).toEqual({ width: 2000, height: 1500 });
    expect(fitSize(1000, 3000)).toEqual({ width: 667, height: 2000 });
    expect(fitSize(800, 600)).toEqual({ width: 800, height: 600 });
  });
  it('converts to grayscale and keeps alpha', () => {
    const d = new Uint8ClampedArray([255, 0, 0, 128, 10, 10, 10, 255]);
    toGrayscale(d);
    expect(d[0]).toBe(d[1]);
    expect(d[1]).toBe(d[2]);
    expect(d[3]).toBe(128);
    expect([d[4], d[5], d[6]]).toEqual([10, 10, 10]);
  });
});
