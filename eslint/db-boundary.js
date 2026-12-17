const RULE =
  'DB boundary (spec 012, ADR-051): route and MCP code get data only through the scoped capability (c.var.sdb / c.var.onboarding), never Db, tables or drivers.';

const banned = [
  { regex: '^drizzle-orm(/.*)?$', what: 'drizzle-orm' },
  {
    regex: '(^|/)db/(schema|auth-schema|client|types)(\\.[cm]?[jt]s)?$',
    what: 'db schema, client and Db type',
  },
  { regex: '(^|/)db/test(/|$)', what: 'db test helpers (the test scope minter)' },
  { regex: '^@electric-sql/pglite(/.*)?$', what: '@electric-sql/pglite' },
  { regex: '^pg(/.*)?$', what: 'pg' },
  { regex: '^@vercel/functions(/.*)?$', what: '@vercel/functions' },
];

/** Trusted-zone functions whose first parameter is the raw `Db`. */
const DB_TAKERS =
  '/^(resolveScope|createScopedDb|scopedDb|scopeResolver|createHousehold|onboardingFor|grantsFor|readMe)$/';

/** esquery regex literals cannot contain `/`, so it is written as `\x2F` in selectors. */
const selectorRegex = (regex) => `/${regex.replaceAll('/', '\\x2F')}/`;

/**
 * `no-restricted-imports` only sees static import/export declarations, so dynamic `import()`,
 * `import('...')` type queries, `require` and `import x = require()` are banned by syntax.
 */
const bannedSyntax = [
  {
    selector: "ImportExpression[source.type!='Literal']",
    message: `${RULE} Dynamic import() with a computed specifier is forbidden here.`,
  },
  {
    selector: "CallExpression[callee.name='require']",
    message: `${RULE} require() is forbidden here.`,
  },
  {
    selector: 'TSImportEqualsDeclaration',
    message: `${RULE} import = require() is forbidden here.`,
  },
  ...banned.flatMap(({ regex, what }) => [
    {
      selector: `ImportExpression[source.value=${selectorRegex(regex)}]`,
      message: `${RULE} Importing ${what} is forbidden here.`,
    },
    {
      selector: `TSImportType[source.value=${selectorRegex(regex)}]`,
      message: `${RULE} Importing ${what} is forbidden here.`,
    },
  ]),
  // Naming the raw handle through a function that takes it (`Parameters<typeof resolveScope>[0]`)
  // would let boundary code hold `Db` without importing its type.
  ...['TSTypeQuery[exprName.name=%]', 'TSTypeQuery[exprName.right.name=%]'].map((s) => ({
    selector: s.replaceAll('%', DB_TAKERS),
    message: `${RULE} Deriving types from functions that take Db is forbidden here.`,
  })),
];

/**
 * Applies to `apps/app/server/**` except the trusted zone (`server/db`, `server/auth`), tests, and
 * the composition roots that build the Db and bind capabilities (`app.ts`, `dev.ts`, `vercel.ts`,
 * and 011c's `synthetic.ts`, kept out of the production bundle by smoke-output).
 */
export const dbBoundary = {
  files: ['apps/app/server/**/*.ts'],
  // Inline `eslint-disable` and `/* eslint rule: off */` comments are ignored here, so the
  // boundary cannot be switched off from the code it guards.
  linterOptions: { noInlineConfig: true },
  ignores: [
    'apps/app/server/db/**',
    'apps/app/server/auth/**',
    'apps/app/server/app.ts',
    'apps/app/server/dev.ts',
    'apps/app/server/vercel.ts',
    'apps/app/server/synthetic.ts',
    'apps/app/server/**/*.test.ts',
    'apps/app/server/**/test/**',
    'apps/app/server/**/__tests__/**',
  ],
  rules: {
    'no-restricted-imports': [
      'error',
      {
        patterns: banned.map(({ regex, what }) => ({
          regex,
          message: `${RULE} Importing ${what} is forbidden here.`,
        })),
      },
    ],
    'no-restricted-syntax': ['error', ...bannedSyntax],
  },
};

/** The `db/scoped` module, however it is spelled (`../db/scoped.ts`, `../../db/scoped`). */
const SCOPED_MODULE = '(^|/)db/scoped(\\.[cm]?[jt]s)?$';
/** Full-capability names MCP code must not import: it gets only `McpScopedDb` (013b). */
const MCP_BANNED_SCOPED_NAMES = ['ScopedDb', 'scopedDb', 'createScopedDb', 'scopeResolver'];
const MCP_MESSAGE =
  'MCP tools get only the McpScopedDb allow-list (013b): no peer data and no full ScopedDb.';

/**
 * MCP tools never read the other member's data (013a consent promise, spec 013b): `peer` is banned
 * under `server/mcp/**` in every spelling (member access, destructuring, string and template
 * literals), and so are the full-capability names from `db/scoped`, on top of every boundary rule
 * (a later rule entry replaces the earlier one, so both lists are repeated). The `McpScopedDb`
 * type is an allow-list without `peer` either.
 */
export const mcpNoPeer = {
  files: ['apps/app/server/mcp/**/*.ts'],
  ignores: dbBoundary.ignores,
  linterOptions: { noInlineConfig: true },
  rules: {
    'no-restricted-imports': [
      'error',
      {
        patterns: [
          ...banned.map(({ regex, what }) => ({
            regex,
            message: `${RULE} Importing ${what} is forbidden here.`,
          })),
          { regex: SCOPED_MODULE, importNames: MCP_BANNED_SCOPED_NAMES, message: MCP_MESSAGE },
        ],
      },
    ],
    'no-restricted-syntax': [
      'error',
      ...bannedSyntax,
      ...[
        "MemberExpression[property.name='peer']",
        "ObjectPattern > Property[key.name='peer']",
        "Literal[value='peer']",
        "TemplateLiteral[expressions.length=0][quasis.0.value.cooked='peer']",
      ].map((selector) => ({
        selector,
        message:
          'MCP tools must not read peer data (013b): the other member is never shared with Claude.',
      })),
      // 033b (ADR-067): the trusted planner capability reads every member's constraints; MCP gets
      // it only through a spec that narrows it (035).
      ...[
        "MemberExpression[property.name='weekPlanning']",
        "ObjectPattern > Property[key.name='weekPlanning']",
        "Literal[value='weekPlanning']",
        "TemplateLiteral[expressions.length=0][quasis.0.value.cooked='weekPlanning']",
      ].map((selector) => ({
        selector,
        message: 'MCP tools must not use the trusted planner capability (033b) before spec 035.',
      })),
      // Type-only and dynamic routes to the same module bypass `no-restricted-imports`.
      {
        selector: `TSImportType[source.value=${selectorRegex(SCOPED_MODULE)}][qualifier.name=/^(${MCP_BANNED_SCOPED_NAMES.join('|')})$/]`,
        message: MCP_MESSAGE,
      },
      {
        selector: `ImportExpression[source.value=${selectorRegex(SCOPED_MODULE)}]`,
        message: MCP_MESSAGE,
      },
    ],
  },
};

/** The boundary rules cannot be switched off with an eslint-disable comment in the boundary zone. */
export const dbBoundaryNoDisable = {
  files: dbBoundary.files,
  ignores: dbBoundary.ignores,
  rules: {
    '@eslint-community/eslint-comments/no-restricted-disable': [
      'error',
      '@typescript-eslint/no-explicit-any',
      '@typescript-eslint/ban-ts-comment',
      'no-explicit-any',
      'ban-ts-comment',
      'no-restricted-imports',
      'no-restricted-syntax',
    ],
  },
};
