import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { scanStatic } from './insa-scan.ts';
import { insaBundlePlugin } from './vercel-output.ts';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'insa-bundle-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

async function bundle(insaPath: string, required: boolean): Promise<string> {
  mkdirSync(join(dir, 'server/foods'), { recursive: true });
  writeFileSync(join(dir, 'server/foods/insa-bundled.ts'), 'export const insaTable = null;');
  writeFileSync(
    join(dir, 'entry.ts'),
    "import { insaTable } from './server/foods/insa-bundled.ts'; console.log(JSON.stringify(insaTable));",
  );
  await build({
    entryPoints: [join(dir, 'entry.ts')],
    outfile: join(dir, 'out.mjs'),
    bundle: true,
    format: 'esm',
    logLevel: 'silent',
    plugins: [insaBundlePlugin(insaPath, required)],
  });
  return readFileSync(join(dir, 'out.mjs'), 'utf8');
}

describe('insaBundlePlugin', () => {
  it('replaces the module with the table when the file exists', async () => {
    const p = join(dir, 'insa.json');
    writeFileSync(p, '{"marker":"synthetic-table"}');
    expect(await bundle(p, true)).toContain('synthetic-table');
  });
  it('keeps the null default when the file is absent and not required', async () => {
    const out = await bundle(join(dir, 'missing.json'), false);
    expect(out).toContain('null');
    expect(out).not.toContain('synthetic');
  });
  it('throws when required and absent', async () => {
    await expect(bundle(join(dir, 'missing.json'), true)).rejects.toThrow(/INSA table missing/);
  });
});

describe('scanStatic', () => {
  it('finds files containing the pin, recursively', () => {
    mkdirSync(join(dir, 'a/b'), { recursive: true });
    writeFileSync(join(dir, 'a/b/x.js'), 'xx PIN123 yy');
    writeFileSync(join(dir, 'a/y.js'), 'clean');
    expect(scanStatic(dir, 'PIN123')).toEqual([join(dir, 'a/b/x.js')]);
    expect(scanStatic(join(dir, 'a'), 'absent')).toEqual([]);
  });
});

describe('client isolation', () => {
  it('nothing in src imports from server/ or scripts/', () => {
    const src = new URL('../src/', import.meta.url);
    const files = (readdirSync(src, { recursive: true }) as string[]).filter((f) =>
      /\.(ts|tsx)$/.test(f),
    );
    const bad = files.filter((f) =>
      /from\s+['"][^'"]*(?:\bserver|\bscripts)\//.test(readFileSync(new URL(f, src), 'utf8')),
    );
    expect(bad).toEqual([]);
  });
  it('the app build runs foods build before the output and migrations', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
      scripts: { build: string };
    };
    expect(pkg.scripts.build).toBe(
      'pnpm typecheck && vite build && node scripts/foods/run.ts build && node scripts/vercel-output.ts && node scripts/smoke-output.ts && node scripts/db-migrate.ts',
    );
  });
});
