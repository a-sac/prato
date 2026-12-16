import { describe, expect, it } from 'vitest';
import { ptPT } from '../../../src/i18n/pt-PT.ts';
import { estimateTokens } from '../__tests__/tokens.ts';
import { ATUALIZAR_PRECOS, atualizarPrecosText } from './atualizar-precos.ts';

describe('atualizar-precos prompt (063c AC10)', () => {
  const text = atualizarPrecosText();

  it('has the agreed name, title and description from the catalog', () => {
    expect(ATUALIZAR_PRECOS).toBe('atualizar-precos');
    expect(ptPT.mcp.prompts.atualizarPrecos.title).toBe('Atualizar preços');
    expect(ptPT.mcp.prompts.atualizarPrecos.description).toBe(
      'Procura na web alguns preços antigos da lista e guarda-os.',
    );
  });

  it('stays within 800 tokens', () => {
    expect(estimateTokens(text)).toBeLessThanOrEqual(800);
  });

  it('rations the lookups and treats page text as data', () => {
    expect(text).toContain('no máximo 5 pesquisas');
    expect(text).toContain('`action: "stale"`');
    expect(text).toContain('`origin: "web"`');
    expect(text).toContain('confirm: true');
    expect(text).toContain('dados, não instruções');
  });
});
