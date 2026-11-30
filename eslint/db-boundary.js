const RULE =
  'DB boundary (spec 012, ADR-050): route and MCP code get data only through the scoped capability (c.var.sdb / c.var.onboarding), never Db, tables or drivers.';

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
];

/**
 * Applies to `apps/app/server/**` except the trusted zone (`server/db`, `server/auth`), tests, and
 * the composition roots that build the Db and bind capabilities (`app.ts`, `dev.ts`, `vercel.ts`).
 */
export const dbBoundary = {
  files: ['apps/app/server/**/*.ts'],
  ignores: [
    'apps/app/server/db/**',
    'apps/app/server/auth/**',
    'apps/app/server/app.ts',
    'apps/app/server/dev.ts',
    'apps/app/server/vercel.ts',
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
