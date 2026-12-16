import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { build, type Rolldown } from 'vite';
import { describe, expect, it } from 'vitest';

// 041d bundle budget (AC10): the product-index chunk (with its catalog data) stays <= 14 kB gzip
// and the loader added to the entry <= 1 kB gzip. Measured by bundling the real lazy loader
// (`use-product-index.ts`) with React external, so it needs no prior `vite build` and runs in CI.
const SRC = join(import.meta.dirname, '..');
const kB = (code: string | Uint8Array) => gzipSync(code).length / 1000;

describe('product index bundle budget (041d)', () => {
  it('product-index chunk <= 14 kB gzip, entry growth <= 1 kB gzip', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'prato-budget-'));
    try {
      const entry = join(dir, 'entry.ts');
      writeFileSync(
        entry,
        `import { useProductIndex } from ${JSON.stringify(join(SRC, 'shopping/use-product-index.ts'))};\nexport { useProductIndex };\n`,
      );
      const out = (await build({
        configFile: false,
        logLevel: 'silent',
        root: dir,
        resolve: { alias: { '@': SRC } },
        build: {
          write: false,
          minify: true,
          lib: { entry, formats: ['es'], fileName: 'entry' },
          rolldownOptions: { external: ['react'] },
        },
      })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
      const chunks = (Array.isArray(out) ? out.flatMap((o) => o.output) : out.output).filter(
        (o): o is Rolldown.OutputChunk => o.type === 'chunk',
      );
      const main = chunks.find((c) => c.isEntry);
      // The combobox (React Aria) is lazy too but has its own budget (026h); count the rest.
      const lazy = chunks.filter(
        (c) => !c.isEntry && !c.moduleIds.some((m) => m.includes('react-aria')),
      );
      expect(main).toBeDefined();
      expect(lazy.length).toBeGreaterThan(0);
      const lazySize = lazy.reduce((n, c) => n + kB(c.code), 0);
      expect(kB(main?.code ?? '')).toBeLessThanOrEqual(1);
      expect(lazySize).toBeLessThanOrEqual(14);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);

  it('the Itens recorrentes screen stays out of the entry chunk (041e)', () => {
    const router = readFileSync(join(SRC, 'router.tsx'), 'utf8');
    expect(router).not.toMatch(/^import .* from '@\/screens\/Recorrentes';/m);
    expect(router).toMatch(/import\('@\/screens\/Recorrentes'\)/);
  });

  it('the Lojas screen stays out of the entry chunk (060d)', () => {
    const router = readFileSync(join(SRC, 'router.tsx'), 'utf8');
    expect(router).not.toMatch(/^import .* from '@\/screens\/Lojas';/m);
    expect(router).toMatch(/import\('@\/screens\/Lojas'\)/);
  });

  it('the receipt screen stays out of the entry chunk (062e)', () => {
    const router = readFileSync(join(SRC, 'router.tsx'), 'utf8');
    expect(router).not.toMatch(/^import .* from '@\/screens\/Talao';/m);
    expect(router).toMatch(/import\('@\/screens\/Talao'\)/);
  });
});

describe('cost estimate card bundle (064c)', () => {
  it('the card stays out of the entry chunk and Compras loads it lazily', () => {
    const compras = readFileSync(join(SRC, 'screens/Compras.tsx'), 'utf8');
    expect(compras).not.toMatch(/^import .* from '@\/shopping\/(StoreTotalCard|BudgetBar)';/m);
    expect(compras).toMatch(/lazy\(\(\) => import\('@\/shopping\/StoreTotalCard'\)\)/);
  });
});
