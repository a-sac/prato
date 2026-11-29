const MSG = 'i18n (CLAUDE.md rule 5): user-facing copy lives in src/i18n/pt-PT.ts; use t(key).';

/** Flags hard-coded UI copy in the app TSX sources (tests excluded). */
export const i18nLiterals = {
  files: ['apps/app/src/**/*.tsx'],
  ignores: ['apps/app/src/**/*.test.tsx', 'apps/app/src/test/**'],
  rules: {
    'no-restricted-syntax': [
      'error',
      { selector: 'JSXText[value=/\\S/]', message: `${MSG} Literal JSX text found.` },
      {
        selector: 'JSXAttribute[name.name=/^(aria-label|title|placeholder|alt)$/] > Literal',
        message: `${MSG} Literal attribute value found.`,
      },
      {
        selector:
          'JSXAttribute[name.name=/^(aria-label|title|placeholder|alt)$/] > JSXExpressionContainer > :matches(Literal[value=/\\S/], TemplateLiteral)',
        message: `${MSG} Literal attribute value found.`,
      },
      {
        selector: 'JSXElement > JSXExpressionContainer > Literal[value=/\\S/]',
        message: `${MSG} Literal JSX child found.`,
      },
    ],
  },
};
