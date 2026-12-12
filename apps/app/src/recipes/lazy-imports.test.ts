import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

// 026h bundle budget: the catalog index and the combobox (React Aria) stay out of the entry chunk.
const SRC = join(import.meta.dirname, '..');

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return sources(p);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [p] : [];
  });
}

const files = sources(SRC).map((p) => ({ file: relative(SRC, p), text: readFileSync(p, 'utf8') }));

describe('lazy imports (026h)', () => {
  it('only food-index.ts and product-index.ts reference content/foods/', () => {
    const hits = files.filter((f) => f.text.includes('content/foods/')).map((f) => f.file);
    expect(hits).toEqual([join('recipes', 'food-index.ts'), join('shopping', 'product-index.ts')]);
  });

  it('only shopping/product-index.ts references content/products/ and grocery.json (041d)', () => {
    const hits = files
      .filter((f) => f.text.includes('content/products/') || f.text.includes('grocery.json'))
      .map((f) => f.file);
    expect(hits).toEqual([join('shopping', 'product-index.ts')]);
  });

  it.each(['food-index', 'food-combobox', 'product-index'])(
    '%s is only reached through import()',
    (name) => {
      const bad: string[] = [];
      for (const { file, text } of files) {
        for (const line of text.split('\n')) {
          if (!new RegExp(`['"][^'"]*/${name}(\\.tsx?)?['"]`).test(line)) continue;
          // `import type` is erased at build time: it pulls nothing into the entry chunk.
          if (!line.includes('import(') && !/^\s*import type\b/.test(line))
            bad.push(`${file}: ${line.trim()}`);
        }
      }
      expect(bad).toEqual([]);
    },
  );
});
