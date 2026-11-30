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
  },
};
