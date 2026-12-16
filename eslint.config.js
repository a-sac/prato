import eslint from '@eslint/js';
import comments from '@eslint-community/eslint-plugin-eslint-comments/configs';
import vitest from '@vitest/eslint-plugin';
import prettier from 'eslint-config-prettier';
import jsxA11y from 'eslint-plugin-jsx-a11y';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';
import { dbBoundary, dbBoundaryNoDisable, mcpNoPeer } from './eslint/db-boundary.js';
import { domainPurity } from './eslint/domain-purity.js';
import { i18nLiterals } from './eslint/i18n-literals.js';

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/build/**',
      '**/coverage/**',
      'data/**',
      '**/.cache/**',
      '.claude/**',
      '.vercel/**',
      '**/dev-dist/**',
      '**/.e2e/**',
      '**/e2e/.auth/**',
    ],
  },
  eslint.configs.recommended,
  {
    files: ['**/*.ts', '**/*.tsx'],
    extends: [tseslint.configs.strictTypeChecked, tseslint.configs.stylisticTypeChecked],
    languageOptions: {
      parserOptions: {
        projectService: {
          allowDefaultProject: [
            '*.js',
            '*.config.ts',
            'eslint/*.js',
            'eslint/*.d.ts',
            'packages/*/vitest.config.ts',
            'apps/*/vitest.config.ts',
            'apps/*/drizzle.config.ts',
            'apps/*/vite.config.ts',
            'apps/*/pwa-assets.config.ts',
            'apps/*/playwright.config.ts',
          ],
        },
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/ban-ts-comment': [
        'error',
        {
          'ts-expect-error': 'allow-with-description',
          'ts-ignore': true,
          'ts-nocheck': true,
          'ts-check': false,
          minimumDescriptionLength: 5,
        },
      ],
    },
  },
  {
    files: ['**/*.js'],
    extends: [tseslint.configs.disableTypeChecked],
  },
  {
    files: ['**/*.test.ts', '**/*.test.tsx', '**/test/**/*.ts'],
    plugins: { vitest },
    rules: {
      'vitest/no-disabled-tests': 'error',
      'vitest/no-focused-tests': 'error',
    },
  },
  comments.recommended,
  {
    rules: {
      '@eslint-community/eslint-comments/require-description': ['error', { ignore: [] }],
      '@eslint-community/eslint-comments/no-restricted-disable': [
        'error',
        '@typescript-eslint/no-explicit-any',
        '@typescript-eslint/ban-ts-comment',
        'no-explicit-any',
        'ban-ts-comment',
      ],
    },
  },
  {
    files: ['apps/app/src/**/*.tsx'],
    extends: [reactHooks.configs.flat.recommended, jsxA11y.flatConfigs.strict],
  },
  domainPurity,
  dbBoundary,
  dbBoundaryNoDisable,
  mcpNoPeer,
  i18nLiterals,
  prettier,
);
