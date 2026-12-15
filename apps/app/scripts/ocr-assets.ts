import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import type { Plugin } from 'vite';

/**
 * Self-hosted OCR assets (spec 062d, ADR-117). Tesseract.js never talks to a third-party CDN: its
 * worker, the LSTM-only cores and the `por` model are served from `/ocr/` (dev middleware and
 * build output). They are not part of the app bundle and not in the service-worker precache.
 */
export const OCR_PATH = '/ocr/';

const require = createRequire(import.meta.url);
const pkgDir = (name: string): string => dirname(require.resolve(`${name}/package.json`));
const pkgVersion = (name: string): string =>
  (JSON.parse(readFileSync(join(pkgDir(name), 'package.json'), 'utf8')) as { version: string })
    .version;

/**
 * The files keep fixed names, so the directory carries the pinned versions: a Tesseract bump
 * changes every URL and the service worker (CacheFirst) cannot pin a stale worker or core.
 */
export const OCR_VERSION = ['tesseract.js', 'tesseract.js-core', '@tesseract.js-data/por']
  .map(pkgVersion)
  .join('-');
export const OCR_BASE = `${OCR_PATH}${OCR_VERSION}/`;

interface OcrFile {
  /** File name under `/ocr/`. */
  name: string;
  /** Absolute source path, or null when `content` is generated. */
  from: string | null;
  content?: string;
  type: string;
}

const CORES = [
  'tesseract-core-lstm.wasm.js',
  'tesseract-core-simd-lstm.wasm.js',
  'tesseract-core-relaxedsimd-lstm.wasm.js',
] as const;

/** Package names whose licence must be Apache-2.0 (or MIT for the model data) and ship in /ocr/. */
export const OCR_PACKAGES = {
  'tesseract.js': { licences: ['Apache-2.0'], file: 'LICENSE.md', out: 'LICENSE-tesseract.js.md' },
  'tesseract.js-core': {
    licences: ['Apache-2.0'],
    file: 'LICENSE',
    out: 'LICENSE-tesseract.js-core.txt',
  },
  '@tesseract.js-data/por': {
    licences: ['Apache-2.0', 'MIT'],
    file: null,
    out: 'LICENSE-por-data.txt',
  },
  'pdfjs-dist': { licences: ['Apache-2.0'], file: 'LICENSE', out: 'LICENSE-pdfjs-dist.txt' },
} as const;

export function ocrFiles(): OcrFile[] {
  const ts = pkgDir('tesseract.js');
  const core = pkgDir('tesseract.js-core');
  const por = pkgDir('@tesseract.js-data/por');
  const files: OcrFile[] = [
    { name: 'worker.min.js', from: join(ts, 'dist', 'worker.min.js'), type: 'text/javascript' },
    ...CORES.map((name) => ({ name, from: join(core, name), type: 'text/javascript' })),
    {
      name: 'por.traineddata.gz',
      from: join(por, '4.0.0_best_int', 'por.traineddata.gz'),
      type: 'application/gzip',
    },
  ];
  for (const [pkg, meta] of Object.entries(OCR_PACKAGES)) {
    const dir = pkgDir(pkg);
    const content = meta.file
      ? readFileSync(join(dir, meta.file), 'utf8')
      : `${pkg}\nLicense: ${(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { license: string }).license}\n`;
    files.push({ name: meta.out, from: null, content, type: 'text/plain; charset=utf-8' });
  }
  return files;
}

export function ocrAssets(): Plugin {
  return {
    name: 'prato-ocr-assets',
    configureServer(server) {
      const byName = new Map(ocrFiles().map((f) => [f.name, f]));
      server.middlewares.use((req, res, next) => {
        const url = (req.url ?? '').split('?')[0] ?? '';
        if (!url.startsWith(OCR_BASE)) {
          next();
          return;
        }
        const file = byName.get(url.slice(OCR_BASE.length));
        if (!file) {
          next();
          return;
        }
        res.setHeader('Content-Type', file.type);
        res.setHeader('Content-Security-Policy', "script-src 'self' 'wasm-unsafe-eval'");
        res.end(file.from ? readFileSync(file.from) : file.content);
      });
    },
    generateBundle() {
      for (const f of ocrFiles()) {
        this.emitFile({
          type: 'asset',
          fileName: `ocr/${OCR_VERSION}/${f.name}`,
          source: f.from ? readFileSync(f.from) : (f.content ?? ''),
        });
      }
    },
  };
}
