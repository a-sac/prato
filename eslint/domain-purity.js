const RULE = 'Domain purity (CLAUDE.md rule 1): inject the clock/seed and avoid IO.';

const forbiddenImports = [
  'fs',
  'path',
  'drizzle-orm',
  'hono',
  'react',
  'better-auth',
  '@prato/app',
];

/** Untyped purity rules for packages/domain/src/**. */
export const domainPurity = {
  files: ['packages/domain/src/**/*.ts'],
  ignores: ['packages/domain/src/**/*.test.ts'],
  rules: {
    'no-restricted-syntax': [
      'error',
      {
        selector: "NewExpression[callee.name='Date'][arguments.length=0]",
        message: `${RULE} Zero-argument new Date() reads the clock; use an injected now().`,
      },
    ],
    'no-restricted-properties': [
      'error',
      {
        object: 'Math',
        property: 'random',
        message: `${RULE} Math.random() is forbidden; use the seeded RNG (random.ts).`,
      },
      {
        object: 'Date',
        property: 'now',
        message: `${RULE} Date.now() is forbidden; use an injected clock.`,
      },
    ],
    'no-restricted-globals': [
      'error',
      ...['fetch', 'process', 'crypto'].map((name) => ({
        name,
        message: `${RULE} Global ${name} is forbidden in the domain.`,
      })),
    ],
    'no-restricted-imports': [
      'error',
      {
        patterns: [
          { group: ['node:*'], message: `${RULE} node:* imports are forbidden.` },
          ...forbiddenImports.map((name) => ({
            group: [name, `${name}/*`],
            message: `${RULE} Importing ${name} is forbidden in the domain.`,
          })),
        ],
      },
    ],
  },
};
