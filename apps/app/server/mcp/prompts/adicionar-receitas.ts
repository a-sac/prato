/**
 * `adicionar-receitas` (spec 035a2): the prompt a member picks in their Claude to add dishes the
 * household already cooks. Title, description and text live in the pt-PT catalog (CLAUDE.md rule
 * 5); `{shape}` is filled with `RECIPE_INPUT_SHAPE`, the single source of the input format. No
 * arguments and no data.
 */
import { RECIPE_INPUT_SHAPE } from '@prato/domain';
import type { McpServer } from '@modelcontextprotocol/server';
import { ptPT } from '../../../src/i18n/pt-PT.ts';

export const ADICIONAR_RECEITAS = 'adicionar-receitas';

const copy = ptPT.mcp.prompts.adicionarReceitas;

export function adicionarReceitasText(): string {
  return copy.text.replace('{shape}', RECIPE_INPUT_SHAPE);
}

export function registerAdicionarReceitasPrompt(server: McpServer): void {
  server.registerPrompt(
    ADICIONAR_RECEITAS,
    { title: copy.title, description: copy.description },
    () => ({
      messages: [{ role: 'user', content: { type: 'text', text: adicionarReceitasText() } }],
    }),
  );
}
