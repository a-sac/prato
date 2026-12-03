import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import config from '../../drizzle.config.ts';

const appDir = fileURLToPath(new URL('../../', import.meta.url));

function testFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    if (d.name === 'node_modules' || d.name === 'dist') return [];
    const p = join(dir, d.name);
    if (d.isDirectory()) return testFiles(p);
    return /\.test\.tsx?$/.test(d.name) || p.includes('/test/') ? [p] : [];
  });
}

describe('no credentials path (AC8)', () => {
  it('drizzle config is generate-only', () => {
    expect(config).toEqual({
      dialect: 'postgresql',
      schema: './server/db/schema.ts',
      out: './server/db/migrations',
    });
    expect(Object.keys(config)).not.toContain('dbCredentials');
  });

  it('drizzle config reads no environment', () => {
    const src = readFileSync(join(appDir, 'drizzle.config.ts'), 'utf8');
    expect(src).not.toMatch(/process\.env|dbCredentials/);
  });

  it('there is no db:push or db:studio script', () => {
    for (const file of ['package.json', '../../package.json']) {
      const pkg = JSON.parse(readFileSync(join(appDir, file), 'utf8')) as {
        scripts: Record<string, string>;
      };
      const scripts = Object.entries(pkg.scripts).map(([k, v]) => `${k} ${v}`);
      for (const s of scripts) expect(s).not.toMatch(/db:push|db:studio|drizzle-kit (push|studio)/);
    }
  });

  it('no test imports a DB driver (010a AC10)', () => {
    const self = fileURLToPath(import.meta.url);
    const files = [
      ...testFiles(join(appDir, 'server')),
      ...testFiles(join(appDir, 'scripts')),
    ].filter((f) => f !== self);
    expect(files.length).toBeGreaterThan(0);
    const banned =
      /@neondatabase|drizzle-orm\/neon|drizzle-orm\/node-postgres|@vercel\/functions|from\s+['"]pg['"]|import\(\s*['"]pg['"]\s*\)/;
    for (const f of files) {
      expect({ f, driver: banned.test(readFileSync(f, 'utf8')) }).toEqual({ f, driver: false });
    }
  });
});
