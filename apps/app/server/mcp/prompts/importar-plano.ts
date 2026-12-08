/**
 * `importar-plano` (spec 022): the prompt a user picks in their Claude to import the dietitian's plan
 * from a PDF or photos. Title, description and text live in the pt-PT catalog (CLAUDE.md rule 5);
 * `{shape}` is filled with `PLAN_DRAFT_SHAPE`, the single source of the draft format. No arguments
 * and no data: the file itself never reaches Prato.
 */
import { PLAN_DRAFT_SHAPE } from '@prato/domain';
import type { McpServer } from '@modelcontextprotocol/server';
import { ptPT } from '../../../src/i18n/pt-PT.ts';

export const IMPORTAR_PLANO = 'importar-plano';

const copy = ptPT.mcp.prompts.importarPlano;

export function importarPlanoText(): string {
  return copy.text.replace('{shape}', PLAN_DRAFT_SHAPE);
}

export function registerImportarPlanoPrompt(server: McpServer): void {
  server.registerPrompt(
    IMPORTAR_PLANO,
    { title: copy.title, description: copy.description },
    () => ({
      messages: [{ role: 'user', content: { type: 'text', text: importarPlanoText() } }],
    }),
  );
}
