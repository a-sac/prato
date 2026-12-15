import { mkdtempSync, rmSync } from 'node:fs';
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
// First render = entry + its static imports, always >= the entry alone, so it is the single
// binding JS gate and there is no separate entry check.
const BUDGET = { firstRender: 201, lazyRoute: 40, css: 10 } as const;
const kB = (code: string | Uint8Array) => gzipSync(code).length / 1000;

let chunks: Rolldown.OutputChunk[] = [];
let assets: Rolldown.OutputAsset[] = [];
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
}, 180_000);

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
    const lazy = chunks.filter((c) => c.isDynamicEntry && !c.isEntry);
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
