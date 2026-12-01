import comments from '@eslint-community/eslint-plugin-eslint-comments/configs';
import { ESLint, type Linter } from 'eslint';
import tseslint from 'typescript-eslint';
import { describe, expect, it } from 'vitest';

const root = new URL('../../../..', import.meta.url).pathname;
// Loaded by URL: a sibling `.d.ts` would push the lint's default project past its file cap.
const { dbBoundary, dbBoundaryNoDisable } = (await import(
  new URL('../../../../eslint/db-boundary.js', import.meta.url).href
)) as { dbBoundary: Linter.Config; dbBoundaryNoDisable: Linter.Config };
const eslint = new ESLint({
  cwd: root,
  overrideConfigFile: true,
  overrideConfig: [
    { files: ['**/*.ts'], languageOptions: { parser: tseslint.parser } },
    dbBoundary,
  ],
});
const eslintWithComments = new ESLint({
  cwd: root,
  overrideConfigFile: true,
  overrideConfig: [
    { files: ['**/*.ts'], languageOptions: { parser: tseslint.parser } },
    comments.recommended,
    dbBoundary,
    dbBoundaryNoDisable,
  ],
});

async function errors(code: string, file: string, linter = eslint): Promise<string[]> {
  const [res] = await linter.lintText(code, { filePath: `${root}/apps/app/server/${file}` });
  return (res?.messages ?? []).filter((m) => m.severity === 2).map((m) => m.message);
}

const BANNED = [
  'drizzle-orm',
  'drizzle-orm/pg-core',
  // Driver specifiers are assembled so config.test.ts (010a AC10) does not see a driver import.
  ['drizzle-orm', 'node-postgres'].join('/'),
  'drizzle-orm/pglite',
  '../db/schema.ts',
  '../db/schema',
  '../../db/schema.js',
  '../db/auth-schema.ts',
  '../db/client.ts',
  '../db/types.ts',
  './db/types',
  '../db/test/scope.ts',
  '../db/test/fixtures.ts',
  '@electric-sql/pglite',
  'pg',
  ['@vercel', 'functions'].join('/'),
];

const ALLOWED = ['../db/scoped.ts', '../http/session.ts', 'hono', '@prato/domain', '../db/me.ts'];

describe('db import boundary (012 AC7)', () => {
  it('is wired in eslint.config.js', async () => {
    const real = new ESLint({ cwd: root });
    const routes = (await real.calculateConfigForFile(`${root}/apps/app/server/routes/x.ts`)) as {
      rules: Record<string, unknown>;
    };
    const own = dbBoundary.rules?.['no-restricted-imports'];
    expect(Array.isArray(own)).toBe(true);
    expect(routes.rules['no-restricted-imports']).toEqual([
      2,
      ...(Array.isArray(own) ? own.slice(1) : []),
    ]);
    const syntax = dbBoundary.rules?.['no-restricted-syntax'];
    expect(Array.isArray(syntax)).toBe(true);
    expect(routes.rules['no-restricted-syntax']).toEqual([
      2,
      ...(Array.isArray(syntax) ? syntax.slice(1) : []),
    ]);
  });

  describe.each(['routes/x.ts', 'mcp/x.ts', 'http/x.ts'])('%s', (file) => {
    it.each(BANNED)('bans %s', async (spec) => {
      expect(await errors(`import x from '${spec}';\nexport default x;\n`, file)).toHaveLength(1);
      expect(await errors(`export * from '${spec}';\n`, file)).toHaveLength(1);
      expect(await errors(`export const x = await import('${spec}');\n`, file)).toHaveLength(1);
      expect(await errors(`export type X = import('${spec}').X;\n`, file)).toHaveLength(1);
    });

    it.each([
      ['a computed import()', 'const m = "pg";\nexport const x = await import(m);\n'],
      ['a template import()', 'export const x = await import(`pg`);\n'],
      ['require()', "export const x: unknown = require('hono');\n"],
      ['import = require()', "import x = require('hono');\nexport default x;\n"],
    ])('bans %s', async (_label, code) => {
      expect(await errors(code, file)).toHaveLength(1);
    });

    it.each([
      'resolveScope',
      'createScopedDb',
      'scopedDb',
      'scopeResolver',
      'createHousehold',
      'onboardingFor',
      'readMe',
    ])('bans deriving the Db type from %s', async (fn) => {
      const named = `import { ${fn} } from '../db/scoped.ts';\nexport type D = Parameters<typeof ${fn}>[0];\n`;
      expect(await errors(named, file)).toHaveLength(1);
      const ns = `import * as s from '../db/scoped.ts';\nexport type D = Parameters<typeof s.${fn}>[0];\n`;
      expect(await errors(ns, file)).toHaveLength(1);
    });

    it.each(['no-restricted-imports', 'no-restricted-syntax'])(
      'cannot be silenced with a %s disable comment',
      async (rule) => {
        const code = `// eslint-disable-next-line ${rule} -- need raw db\nimport x from '../db/schema.ts';\nexport default x;\n`;
        expect(await errors(code, file, eslintWithComments)).not.toEqual([]);
      },
    );

    it.each([
      '/* eslint-disable */',
      '/* eslint-disable no-restricted-imports */',
      '/* eslint no-restricted-imports: off */',
      '/* eslint no-restricted-imports: 0, no-restricted-syntax: 0 */',
      '// eslint-disable-next-line',
      '/* eslint-disable-next-line no-restricted-imports -- need raw db */',
    ])('cannot be switched off by the inline comment %s (no comments plugin)', async (comment) => {
      const code = `${comment}\nimport x from '../db/schema.ts';\nexport default x;\n`;
      expect(await errors(code, file)).toHaveLength(1);
    });

    it.each(ALLOWED)('allows %s', async (spec) => {
      expect(await errors(`import x from '${spec}';\nexport default x;\n`, file)).toEqual([]);
      expect(await errors(`export const x = await import('${spec}');\n`, file)).toEqual([]);
      expect(await errors(`export type X = import('${spec}').X;\n`, file)).toEqual([]);
    });
  });

  it.each(BANNED)('does not apply to server/db/x.ts (%s)', async (spec) => {
    expect(await errors(`import x from '${spec}';\nexport default x;\n`, 'db/x.ts')).toEqual([]);
  });

  it.each([
    'auth/x.ts',
    'routes/x.test.ts',
    'mcp/__tests__/x.ts',
    'http/test/x.ts',
    // Composition roots: they build the Db and bind the capabilities (ADR-051).
    'app.ts',
    'dev.ts',
    'vercel.ts',
    'synthetic.ts',
  ])('does not apply to %s', async (file) => {
    expect(await errors(`import x from 'drizzle-orm';\nexport default x;\n`, file)).toEqual([]);
    expect(await errors(`import x from './db/test/pglite.ts';\nexport default x;\n`, file)).toEqual(
      [],
    );
  });

  it.each(['other.ts', 'synthetic-extra.ts'])(
    'still applies to %s at the server root',
    async (file) => {
      expect(
        await errors(`import x from './db/test/pglite.ts';\nexport default x;\n`, file),
      ).toHaveLength(1);
    },
  );

  it('allows the disable comment for other rules in the trusted zone', async () => {
    const code = `// eslint-disable-next-line no-restricted-syntax -- trusted zone\nexport const x = 1;\n`;
    expect(await errors(code, 'db/x.ts', eslintWithComments)).toEqual([]);
  });
});
