/**
 * `atualizar-precos` (spec 063c): the prompt a member picks in their Claude to refresh a few old or
 * missing shopping-list prices from the web. Rationed: one `stale` call, at most 5 lookups, one
 * `record` call. Title, description and text live in the pt-PT catalog (CLAUDE.md rule 5). No
 * arguments and no data: Prato never browses.
 */
import type { McpServer } from '@modelcontextprotocol/server';
import { ptPT } from '../../../src/i18n/pt-PT.ts';

export const ATUALIZAR_PRECOS = 'atualizar-precos';

const copy = ptPT.mcp.prompts.atualizarPrecos;

export function atualizarPrecosText(): string {
  return copy.text;
}

export function registerAtualizarPrecosPrompt(server: McpServer): void {
  server.registerPrompt(
    ATUALIZAR_PRECOS,
    { title: copy.title, description: copy.description },
    () => ({
      messages: [{ role: 'user', content: { type: 'text', text: atualizarPrecosText() } }],
    }),
  );
}
