import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// 066h P1: byte budgets on the real production build (`write: false`, gzip sizes), so no prior
// `vite build` is needed and a regression fails CI. Measured on develop before route splitting:
// entry 249.95 kB gzip. Route splitting plus the domain `sideEffects: false` flag reached
// 199.14 kB; the rest is React DOM, the router, Query, the auth client, tailwind-merge and the
// single pt-PT catalog, so the first-render budget is measured + 2 kB (ADR-114, ADR-096 pattern).
// 062e: the receipt route, adapter and strings on top of develop (with 064c) measure 202.742, so
// the cap is 202.8 (measured delta only). 063c: the `atualizar-precos` MCP prompt strings in the
// single catalog on top of that measure 203.389, so the cap is 203.4.
// First render = entry + its static imports, always >= the entry alone, so it is the single
// binding JS gate and there is no separate entry check.
// 064d: the static 064 catalog strings took first render to 201.14 kB (+0.14 over the 201 budget,
// under the 1 kB ADR-114 limit), so the budget is 202 kB with 0.86 kB of headroom left.
// 027f: the bank-in-planner strings and Semana/DayCard wiring on top of develop measure 204.158
// (064d and 063c included) measured 204.158 before merging 062e and 064c; merged with them CI
// measured 205.276 in CI; on top of 028d it measures 205.314 (CI +-0.04), so the cap is 205.4 (measured
// delta only).
// 064d took first render to 201.14 kB; 062e plus 064c measure 202.916 kB, so the cap is
// 202.916 + 2 = 204.916, rounded up to 205 (ADR-114, ADR-117 amendment 062f). 064d's unmeasured
// 204 was replaced by this measured figure.
// 028d: the Preferências alimentares and Receitas novas strings (the prefs adapter loads lazily)
// measure 204.564 on top of that, so 205 still holds (before 027f).
// 028g: the sample-week strings in the single catalog plus the `sample` method on the entry week
// adapter measure 205.728 (+0.33, CI 205.73), so the cap is 205.8 (measured delta only). The
// one-person summary string (028g review) measures 205.812 in CI, so the cap is 205.9.
// 032d: the Semana leftover-label strings and wiring measure 206.103 in CI, so the cap is 206.2
// (the measured delta only, ADR-114 amendment 032d). Review fix: the Sobras badge icon (lucide
// Recycle, aria-hidden, AC9) measures 206.414, so the cap is 206.5 (measured delta only).
// 032d merged with 028g (develop): the leftover labels plus the sample-week strings measure
// 206.928, so the cap is 207.0 (measured delta only, ADR-114).
// 032e: the carried-leftover and next-week labels (strings plus DayCard/week api wiring) measure
// 207.152 locally and 207.157 in CI, so the cap is 207.2 (measured delta only, ADR-114).
const BUDGET = { firstRender: 207.2, lazyRoute: 40, css: 10 } as const;
// 062d: named exceptions to the 40 kB lazy rule (gzip kB), and the self-hosted OCR download.
const RECEIPT_BUDGET = { pdfChunk: 150, ocrGlue: 15, pdfWorker: 400, ocrDownloadMB: 6 } as const;
const kB = (code: string | Uint8Array) => gzipSync(code).length / 1000;

let chunks: Rolldown.OutputChunk[] = [];
let assets: Rolldown.OutputAsset[] = [];
let rChunks: Rolldown.OutputChunk[] = [];
let rAssets: Rolldown.OutputAsset[] = [];
// vite-plugin-pwa writes sw.js in closeBundle even with `write: false`, so point it at a throwaway
// outDir instead of the real dist.
const outDir = mkdtempSync(join(tmpdir(), 'prato-bundle-'));

afterAll(() => {
  rmSync(outDir, { recursive: true, force: true });
});

beforeAll(async () => {
  // Vitest sets NODE_ENV=test, which would bundle React's development build.
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  const out = (await build({
    mode: 'production',
    configFile: join(import.meta.dirname, '..', '..', 'vite.config.ts'),
    logLevel: 'silent',
    build: { write: false, outDir },
  }).finally(() => {
    process.env.NODE_ENV = previous;
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const all = Array.isArray(out) ? out.flatMap((o) => o.output) : out.output;
  chunks = all.filter((o): o is Rolldown.OutputChunk => o.type === 'chunk');
  assets = all.filter((o): o is Rolldown.OutputAsset => o.type === 'asset');

  // 062d: no screen links the receipt extractor until 062e, so measure its lazy chunks (pdf.js,
  // Tesseract.js glue, the pdf.js worker) from a second build with `extract.ts` as the entry.
  process.env.NODE_ENV = 'production';
  const rOut = (await build({
    mode: 'production',
    configFile: join(import.meta.dirname, '..', '..', 'vite.config.ts'),
    logLevel: 'silent',
    build: {
      write: false,
      outDir: join(outDir, 'receipts'),
      rolldownOptions: {
        preserveEntrySignatures: 'strict',
        input: join(import.meta.dirname, '..', 'receipts', 'extract.ts'),
      },
    },
  }).finally(() => {
    process.env.NODE_ENV = previous;
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const rAll = Array.isArray(rOut) ? rOut.flatMap((o) => o.output) : rOut.output;
  rChunks = rAll.filter((o): o is Rolldown.OutputChunk => o.type === 'chunk');
  rAssets = rAll.filter((o): o is Rolldown.OutputAsset => o.type === 'asset');
}, 300_000);

describe('app bundle budget (066h P1)', () => {
  const entry = () => {
    const found = chunks.find((c) => c.isEntry);
    if (!found) throw new Error('no entry chunk');
    return found;
  };

  it(`JS to first render of /hoje (entry + static imports) <= ${String(BUDGET.firstRender)} kB gzip`, () => {
    const byName = new Map(chunks.map((c) => [c.fileName, c]));
    const seen = new Set<string>();
    const walk = (c: Rolldown.OutputChunk) => {
      if (seen.has(c.fileName)) return;
      seen.add(c.fileName);
      for (const i of c.imports) {
        const dep = byName.get(i);
        if (dep) walk(dep);
      }
    };
    walk(entry());
    const total = [...seen].reduce((n, f) => n + kB(byName.get(f)?.code ?? ''), 0);
    expect(total).toBeLessThanOrEqual(BUDGET.firstRender);
  });

  it(`every lazy route chunk <= ${String(BUDGET.lazyRoute)} kB gzip`, () => {
    const lazy = chunks.filter(
      (c) => c.isDynamicEntry && !c.isEntry && !/^assets\/receipt-(pdf|ocr)-/.test(c.fileName),
    );
    expect(lazy.length).toBeGreaterThan(10);
    const over = lazy
      .map((c) => ({ file: c.fileName, kB: kB(c.code) }))
      .filter((c) => c.kB > BUDGET.lazyRoute);
    expect(over).toEqual([]);
  });

  it(`CSS <= ${String(BUDGET.css)} kB gzip`, () => {
    const css = assets.filter((a) => a.fileName.endsWith('.css'));
    expect(css.length).toBeGreaterThan(0);
    const total = css.reduce((n, a) => n + kB(a.source), 0);
    expect(total).toBeLessThanOrEqual(BUDGET.css);
  });

  it('only the tabs and Entrar are in the entry chunk (route splitting)', () => {
    const ids = entry().moduleIds.join('\n');
    for (const screen of ['Casa', 'Plano', 'Rotina', 'Receita', 'Medicoes', 'Suplementos'])
      expect(ids).not.toMatch(new RegExp(`/screens/${screen}\\.tsx`));
  });
});

describe('receipt libraries are lazy and bounded (062d)', () => {
  const find = (re: RegExp) => rChunks.find((c) => re.test(c.fileName));

  it('no pdfjs-dist or tesseract.js module is in the first-render set', () => {
    const byName = new Map(chunks.map((c) => [c.fileName, c]));
    const entry = chunks.find((c) => c.isEntry);
    const seen = new Set<string>();
    const walk = (c: Rolldown.OutputChunk) => {
      if (seen.has(c.fileName)) return;
      seen.add(c.fileName);
      for (const i of c.imports) {
        const dep = byName.get(i);
        if (dep) walk(dep);
      }
    };
    if (entry) walk(entry);
    const ids = [...seen].flatMap((f) => byName.get(f)?.moduleIds ?? []);
    expect(
      ids.filter((id) =>
        /node_modules\/(?:\.pnpm\/[^/]+\/node_modules\/)?(?:pdfjs-dist|tesseract\.js)\//.test(id),
      ),
    ).toEqual([]);
    expect([...seen].filter((f) => /receipt-(?:pdf|ocr)-/.test(f))).toEqual([]);
  });

  it(`receipt-pdf <= ${String(RECEIPT_BUDGET.pdfChunk)} kB and receipt-ocr <= ${String(RECEIPT_BUDGET.ocrGlue)} kB gzip`, () => {
    const pdf = find(/receipt-pdf-/);
    const ocr = find(/receipt-ocr-/);
    expect(pdf).toBeDefined();
    expect(ocr).toBeDefined();
    expect(kB(pdf?.code ?? '')).toBeLessThanOrEqual(RECEIPT_BUDGET.pdfChunk);
    expect(kB(ocr?.code ?? '')).toBeLessThanOrEqual(RECEIPT_BUDGET.ocrGlue);
  });

  it(`the pdf.js worker <= ${String(RECEIPT_BUDGET.pdfWorker)} kB gzip`, () => {
    const worker =
      rChunks.find((c) => c.fileName.includes('pdf.worker')) ??
      rAssets.find((a) => a.fileName.includes('pdf.worker'));
    expect(worker).toBeDefined();
    const src = worker && 'code' in worker ? worker.code : (worker?.source ?? '');
    expect(kB(src)).toBeLessThanOrEqual(RECEIPT_BUDGET.pdfWorker);
  });

  it(`a first photo downloads <= ${String(RECEIPT_BUDGET.ocrDownloadMB)} MB from /ocr/ (worker + one core + por)`, () => {
    const ocr = rAssets.filter((a) => a.fileName.startsWith('ocr/'));
    const size = (name: string) => {
      const a = ocr.find(
        (x) => /^ocr\/[^/]+\/[^/]+$/.test(x.fileName) && x.fileName.endsWith(`/${name}`),
      );
      expect(a).toBeDefined();
      const src = a?.source ?? '';
      // por.traineddata.gz is already compressed; the rest is gzip/brotli at the edge.
      return name.endsWith('.gz') ? src.length : gzipSync(src).length;
    };
    const cores = ocr.filter((a) => /tesseract-core.*-lstm\.wasm\.js$/.test(a.fileName));
    expect(cores.length).toBe(3);
    const biggestCore = Math.max(...cores.map((a) => size(a.fileName.split('/').pop() ?? '')));
    const total = size('worker.min.js') + biggestCore + size('por.traineddata.gz');
    expect(total / 1e6).toBeLessThanOrEqual(RECEIPT_BUDGET.ocrDownloadMB);
    for (const a of ocr) expect(/\.(?:woff2|html)$/.test(a.fileName)).toBe(false);
  });

  it('none of them is in the service-worker precache', () => {
    // vite-plugin-pwa writes sw.js in closeBundle; its precache manifest follows globIgnores.
    const sw = readFileSync(join(outDir, 'receipts', 'sw.js'), 'utf8');
    expect(sw).not.toMatch(/receipt-(?:pdf|ocr)-|pdf\.worker|ocr\//);
    expect(sw).toContain('prato-receipt-v1');
  });
});
