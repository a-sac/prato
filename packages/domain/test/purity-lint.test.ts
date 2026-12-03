import { ESLint } from 'eslint';
import tseslint from 'typescript-eslint';
import { describe, expect, it } from 'vitest';
import { domainPurity } from '../../../eslint/domain-purity.js';

const eslint = new ESLint({
  cwd: new URL('../../..', import.meta.url).pathname,
  overrideConfigFile: true,
  overrideConfig: [
    { files: ['**/*.ts'], languageOptions: { parser: tseslint.parser } },
    domainPurity,
  ],
});

const filePath = new URL('../../../packages/domain/src/virtual.ts', import.meta.url).pathname;

async function errors(code: string): Promise<string[]> {
  const [res] = await eslint.lintText(code, { filePath });
  return (res?.messages ?? []).filter((m) => m.severity === 2).map((m) => m.message);
}

describe('domain purity lint', () => {
  const bad: [string, string][] = [
    ['Math.random', 'export const x = Math.random();'],
    ['Date.now', 'export const x = Date.now();'],
    ['new Date()', 'export const x = new Date();'],
    ['fetch', "export const x = fetch('/a');"],
    ['process', 'export const x = process.env;'],
    ['crypto', 'export const x = crypto.randomUUID();'],
    ['node:fs', "import 'node:fs';"],
    ['fs', "import 'fs';"],
    ['path', "import 'path';"],
    ['drizzle-orm', "import 'drizzle-orm';"],
    ['hono', "import 'hono';"],
    ['react', "import 'react';"],
    ['better-auth', "import 'better-auth';"],
    ['@prato/app', "import '@prato/app';"],
  ];

  it.each(bad)('rejects %s', async (_name, code) => {
    const errs = await errors(code);
    expect(errs.length).toBeGreaterThanOrEqual(1);
    expect(errs.join(' ')).toContain('Domain purity');
  });

  it('accepts injected clock and seeded rng', async () => {
    const code = `import { seedRng } from './random.ts';
export const f = (now: () => Date) => [now(), new Date(0), seedRng(1)];`;
    expect(await errors(code)).toEqual([]);
  });
});
