import { ESLint } from 'eslint';
import tseslint from 'typescript-eslint';
import { describe, expect, it } from 'vitest';
import { i18nLiterals } from '../../../../eslint/i18n-literals.js';

const root = new URL('../../../..', import.meta.url).pathname;
const eslint = new ESLint({
  cwd: root,
  overrideConfigFile: true,
  overrideConfig: [
    {
      files: ['**/*.tsx'],
      languageOptions: { parser: tseslint.parser, parserOptions: { ecmaFeatures: { jsx: true } } },
    },
    i18nLiterals,
  ],
});

async function errors(code: string, file = 'apps/app/src/virtual.tsx'): Promise<string[]> {
  const [res] = await eslint.lintText(code, { filePath: `${root}/${file}` });
  return (res?.messages ?? []).filter((m) => m.severity === 2).map((m) => m.message);
}

describe('i18n literal lint', () => {
  it('rejects literal JSX text', async () => {
    expect(await errors('export const A = () => <p>Olá</p>;')).toHaveLength(1);
  });

  it.each(['aria-label', 'title', 'placeholder', 'alt'])('rejects literal %s', async (attr) => {
    expect(await errors(`export const A = () => <img ${attr}="x" />;`)).toHaveLength(1);
  });

  it.each(['aria-label', 'title', 'placeholder', 'alt'])(
    'rejects expression-container literal %s',
    async (attr) => {
      expect(await errors(`export const A = () => <img ${attr}={'x'} />;`)).toHaveLength(1);
      expect(await errors(`export const A = () => <img ${attr}={\`x\`} />;`)).toHaveLength(1);
    },
  );

  it('rejects string literal as JSX child', async () => {
    expect(await errors("export const A = () => <p>{'Olá'}</p>;")).toHaveLength(1);
  });

  it('accepts t() usage and whitespace-only text', async () => {
    const code = `export const A = () => (
      <p aria-label={t('a')}>
        {t('b')}
      </p>
    );`;
    expect(await errors(code)).toHaveLength(0);
  });

  it('does not apply to tests', async () => {
    expect(await errors('export const A = () => <p>Olá</p>;', 'apps/app/src/a.test.tsx')).toEqual(
      [],
    );
  });
});
