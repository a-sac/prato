import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { OCR_PACKAGES, ocrFiles } from '../../scripts/ocr-assets.ts';

const require = createRequire(import.meta.url);

describe('receipt libraries (ADR-117)', () => {
  for (const [pkg, meta] of Object.entries(OCR_PACKAGES)) {
    it(`${pkg} has an allowed licence and its notice ships in /ocr/`, () => {
      const dir = dirname(require.resolve(`${pkg}/package.json`));
      const { license } = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as {
        license: string;
      };
      expect(meta.licences as readonly string[]).toContain(license);
      const shipped = ocrFiles().find((f) => f.name === meta.out);
      expect(shipped).toBeDefined();
      expect((shipped?.content ?? '').length).toBeGreaterThan(10);
    });
  }

  it('every self-hosted asset exists on disk', () => {
    const files = ocrFiles();
    expect(files.map((f) => f.name)).toEqual(
      expect.arrayContaining([
        'worker.min.js',
        'tesseract-core-lstm.wasm.js',
        'tesseract-core-simd-lstm.wasm.js',
        'por.traineddata.gz',
      ]),
    );
    for (const f of files) if (f.from) expect(existsSync(f.from)).toBe(true);
  });
});
