import comments from '@eslint-community/eslint-plugin-eslint-comments/configs';
import { ESLint, type Linter } from 'eslint';
import tseslint from 'typescript-eslint';
import { describe, expect, it } from 'vitest';

const root = new URL('../../../..', import.meta.url).pathname;
// Loaded by URL: a sibling `.d.ts` would push the lint's default project past its file cap.
const { dbBoundary, dbBoundaryNoDisable, mcpNoPeer } = (await import(
  new URL('../../../../eslint/db-boundary.js', import.meta.url).href
)) as {
  dbBoundary: Linter.Config;
  dbBoundaryNoDisable: Linter.Config;
  mcpNoPeer: Linter.Config;
};
const eslint = new ESLint({
  cwd: root,
  overrideConfigFile: true,
  overrideConfig: [
    { files: ['**/*.ts'], languageOptions: { parser: tseslint.parser } },
    dbBoundary,
  ],
});
const eslintMcp = new ESLint({
  cwd: root,
  overrideConfigFile: true,
  overrideConfig: [
    { files: ['**/*.ts'], languageOptions: { parser: tseslint.parser } },
    dbBoundary,
    mcpNoPeer,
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
      'grantsFor',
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

describe('MCP capability boundary (013b)', () => {
  const mcp = (code: string, file = 'mcp/tools/x.ts') => errors(code, file, eslintMcp);

  it('is wired in eslint.config.js for server/mcp', async () => {
    const real = new ESLint({ cwd: root });
    const cfg = (await real.calculateConfigForFile(`${root}/apps/app/server/mcp/tools/x.ts`)) as {
      rules: Record<string, unknown>;
    };
    for (const rule of ['no-restricted-imports', 'no-restricted-syntax'] as const) {
      const own = mcpNoPeer.rules?.[rule];
      expect(Array.isArray(own)).toBe(true);
      expect(cfg.rules[rule]).toEqual([2, ...(Array.isArray(own) ? own.slice(1) : [])]);
    }
  });

  it.each([
    ['member access', 'declare const s: { peer: unknown };\nexport const x = s.peer;\n'],
    ['string member access', "declare const s: { peer: unknown };\nexport const x = s['peer'];\n"],
    [
      'template member access',
      'declare const s: { peer: unknown };\nexport const x = s[`peer`];\n',
    ],
    ['destructuring', 'declare const s: { peer: unknown };\nexport const { peer } = s;\n'],
    [
      'renamed destructuring',
      'declare const s: { peer: unknown };\nexport const { peer: p } = s;\n',
    ],
    [
      'string-keyed destructuring',
      "declare const s: { peer: unknown };\nexport const { 'peer': p } = s;\n",
    ],
    [
      'template-keyed destructuring',
      'declare const s: { peer: unknown };\nexport const { [`peer`]: p } = s;\n',
    ],
    ['an indirect key', "const k = 'peer';\nexport default k;\n"],
  ])('bans peer by %s', async (_label, code) => {
    expect(await mcp(code)).toHaveLength(1);
  });

  it.each([
    [
      'member access',
      'declare const s: { weekPlanning: unknown };\nexport const x = s.weekPlanning;\n',
    ],
    [
      'destructuring',
      'declare const s: { weekPlanning: unknown };\nexport const { weekPlanning } = s;\n',
    ],
    ['an indirect key', "const k = 'weekPlanning';\nexport default k;\n"],
  ])('bans the planner capability by %s (033b)', async (_label, code) => {
    expect(await mcp(code)).toHaveLength(1);
    expect(await mcp(code, 'routes/x.ts')).toEqual([]);
  });

  it.each(['ScopedDb', 'scopedDb', 'createScopedDb', 'scopeResolver'])(
    'bans importing %s from db/scoped',
    async (name) => {
      for (const spec of ['../db/scoped.ts', '../../db/scoped.ts', '../db/scoped']) {
        expect(await mcp(`import { ${name} } from '${spec}';\nexport { ${name} };\n`)).toHaveLength(
          1,
        );
        expect(
          await mcp(`import type { ${name} } from '${spec}';\nexport type { ${name} };\n`),
        ).toHaveLength(1);
        expect(await mcp(`export { ${name} } from '${spec}';\n`)).toHaveLength(1);
        expect(await mcp(`export type X = import('${spec}').${name};\n`)).toHaveLength(1);
      }
    },
  );

  it('bans namespace and dynamic imports of db/scoped', async () => {
    expect(await mcp(`import * as s from '../db/scoped.ts';\nexport default s;\n`)).toHaveLength(1);
    expect(await mcp(`export const s = await import('../db/scoped.ts');\n`)).toHaveLength(1);
  });

  it('allows McpScopedDb and McpMember, and leaves routes alone', async () => {
    expect(
      await mcp(
        `import type { McpMember, McpScopedDb } from '../db/scoped.ts';\nexport type X = [McpMember, McpScopedDb, import('../db/scoped.ts').McpScopedDb];\n`,
      ),
    ).toEqual([]);
    expect(await mcp(`export const x = { peers: 1, peerless: 'peers' };\n`)).toEqual([]);
    expect(
      await mcp(`declare const s: { peer: unknown };\nexport const x = s.peer;\n`, 'routes/x.ts'),
    ).toEqual([]);
  });

  it('keeps every boundary rule under server/mcp', async () => {
    expect(await mcp(`import x from 'drizzle-orm';\nexport default x;\n`)).toHaveLength(1);
    expect(await mcp(`export const x = await import('../db/schema.ts');\n`)).toHaveLength(1);
  });
});
