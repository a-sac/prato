import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LIMITS, type ExtractContext } from './types.ts';

const tess = vi.hoisted(() => ({
  createWorker: vi.fn(),
  terminate: vi.fn(),
  recognize: vi.fn(),
}));
vi.mock('tesseract.js', () => ({ createWorker: tess.createWorker, OEM: { LSTM_ONLY: 1 } }));

import { extractImage, ocrCanvases } from './extract-image.ts';

const ctx = (): ExtractContext & { progress: unknown[] } => {
  const progress: unknown[] = [];
  return {
    signal: new AbortController().signal,
    onProgress: (p) => progress.push(p),
    progress,
  };
};

beforeEach(() => {
  tess.terminate.mockReset().mockResolvedValue(undefined);
  tess.recognize.mockReset().mockResolvedValue({
    data: {
      blocks: [
        {
          paragraphs: [
            {
              lines: [
                { text: ' LEITE   1,89\n', confidence: 91.4 },
                { text: '   ', confidence: 10 },
              ],
            },
          ],
        },
      ],
    },
  });
  tess.createWorker.mockReset().mockResolvedValue({
    recognize: tess.recognize,
    terminate: tess.terminate,
  });
});

describe('ocrCanvases (AC10)', () => {
  it('runs LSTM-only por from self-hosted /ocr/ paths, no blob worker, no cache', async () => {
    const c = ctx();
    const canvas = document.createElement('canvas');
    const lines = await ocrCanvases([canvas], c);
    const [langs, oem, opts] = tess.createWorker.mock.calls[0] as [
      string,
      number,
      Record<string, unknown>,
    ];
    expect(langs).toBe('por');
    expect(oem).toBe(1);
    expect(opts).toMatchObject({ workerBlobURL: false, cacheMethod: 'none' });
    for (const k of ['workerPath', 'corePath', 'langPath'])
      expect(String(opts[k])).toMatch(new RegExp(`^${location.origin}/ocr(/|$)`));
    expect(lines).toEqual([{ text: 'LEITE 1,89', conf: 91 }]);
    expect(tess.terminate).toHaveBeenCalledTimes(1);
  });

  it('terminates the worker when the read fails and when it is aborted', async () => {
    tess.recognize.mockRejectedValueOnce(new Error('x'));
    await expect(ocrCanvases([document.createElement('canvas')], ctx())).rejects.toThrow();
    expect(tess.terminate).toHaveBeenCalledTimes(1);
  });

  it('terminates and rejects when aborted while the worker is still being created', async () => {
    const ac = new AbortController();
    let resolveWorker: (w: unknown) => void = () => undefined;
    tess.createWorker.mockReturnValueOnce(
      new Promise((r) => {
        resolveWorker = r;
      }),
    );
    const p = ocrCanvases([document.createElement('canvas')], {
      signal: ac.signal,
      onProgress: () => undefined,
    });
    ac.abort();
    resolveWorker({ recognize: tess.recognize, terminate: tess.terminate });
    await expect(p).rejects.toMatchObject({ code: 'timeout' });
    expect(tess.recognize).not.toHaveBeenCalled();
    expect(tess.terminate).toHaveBeenCalledTimes(1);
  });

  it('terminates and rejects when aborted mid-recognise, without reading further canvases', async () => {
    const ac = new AbortController();
    tess.recognize.mockImplementationOnce(() => {
      ac.abort();
      return Promise.resolve({ data: { blocks: null } });
    });
    const canvases = [document.createElement('canvas'), document.createElement('canvas')];
    await expect(
      ocrCanvases(canvases, { signal: ac.signal, onProgress: () => undefined }),
    ).rejects.toMatchObject({ code: 'timeout' });
    expect(tess.recognize).toHaveBeenCalledTimes(1);
    expect(tess.terminate).toHaveBeenCalledTimes(1);
  });

  it('defaults to a 60 s timeout', () => {
    expect(LIMITS.timeoutMs).toBe(60_000);
  });

  it('maps recognising progress to pct while reading', async () => {
    const c = ctx();
    tess.recognize.mockImplementationOnce(() => {
      const opts = (
        tess.createWorker.mock.calls[0] as [string, number, { logger: (m: unknown) => void }]
      )[2];
      opts.logger({ status: 'recognizing text', progress: 0.5 });
      return Promise.resolve({ data: { blocks: null } });
    });
    await ocrCanvases([document.createElement('canvas')], c);
    expect(c.progress).toEqual([{ phase: 'ocr', pct: 50 }]);
  });
});

describe('extractImage', () => {
  it('reads EXIF-oriented, never creates object URLs, and closes the bitmap', async () => {
    const close = vi.fn();
    const cib = vi.fn().mockResolvedValue({ width: 4000, height: 3000, close });
    vi.stubGlobal('createImageBitmap', cib);
    const create = vi.spyOn(URL, 'createObjectURL');
    const ctx2d = {
      drawImage: vi.fn(),
      getImageData: vi.fn(() => ({ data: new Uint8ClampedArray(4) })),
      putImageData: vi.fn(),
    };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
      ctx2d as unknown as CanvasRenderingContext2D,
    );
    const res = await extractImage(new File(['x'], 'p.jpg', { type: 'image/jpeg' }), ctx());
    expect(cib.mock.calls[0]?.[1]).toEqual({ imageOrientation: 'from-image' });
    expect(ctx2d.drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 2000, 1500);
    expect(close).toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    expect(res.source).toBe('ocr');
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('reports an unreadable image', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn().mockRejectedValue(new Error('bad')));
    await expect(
      extractImage(new File(['x'], 'p.jpg', { type: 'image/jpeg' }), ctx()),
    ).rejects.toMatchObject({
      code: 'unreadable',
    });
    vi.unstubAllGlobals();
  });
});
