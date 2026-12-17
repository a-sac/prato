/**
 * The MCP tool surface (spec 013b, CLAUDE.md rule 3): a fresh `McpServer` per request whose tools
 * close over the caller's capability only. No token, `Db` or user id reaches this directory; the
 * person comes from the `McpScopedDb` the gate resolved from the verified token.
 */
import { McpServer } from '@modelcontextprotocol/server';
import type { McpScopedDb } from '../db/scoped.ts';
import { registerAdicionarReceitasPrompt } from './prompts/adicionar-receitas.ts';
import { registerAtualizarPrecosPrompt } from './prompts/atualizar-precos.ts';
import { registerImportarPlanoPrompt } from './prompts/importar-plano.ts';
import { BODY_ACTIONS, registerBodyTool } from './tools/body.ts';
import { LOG_ACTIONS } from './tools/log.ts';
import { PRICES_ACTIONS, registerPricesTool } from './tools/prices.ts';
import { PLAN_RULES_ACTIONS } from './tools/plan-rules.ts';
import { RECIPES_ACTIONS } from './tools/recipes.ts';
import { registerContextTool } from './tools/context.ts';
import { registerLogTool } from './tools/log.ts';
import { registerPlanRulesTool } from './tools/plan-rules.ts';
import { registerRecipesTool } from './tools/recipes.ts';

export interface ToolDeps {
  /**
   * Resolves the caller's capability, or null when they have no household yet. Memoised and lazy:
   * only tools that touch data pay for the lookup.
   */
  sdb: () => Promise<McpScopedDb | null>;
  clock: () => Date;
  /** The household calendar zone. */
  timeZone: string;
}

export const SERVER_INFO = { name: 'prato', version: '1.0.0' } as const;

/**
 * Every tool and its `action` enum (empty when the tool has no `action`). New tools register here;
 * the drift test in the token-budget suite compares it with the live `tools/list` (spec 015a).
 */
export const TOOL_ACTIONS: Readonly<Record<string, readonly string[]>> = {
  context: [],
  plan_rules: PLAN_RULES_ACTIONS,
  log: LOG_ACTIONS,
  recipes: RECIPES_ACTIONS,
  body: BODY_ACTIONS,
  prices: PRICES_ACTIONS,
};

/** Every tool name, for content-free logging (`tool` is logged only if it is one of these). */
export const TOOL_NAMES: readonly string[] = Object.keys(TOOL_ACTIONS);

/** Every prompt name; compared with the live `prompts/list` by the drift test. */
export const PROMPT_NAMES: readonly string[] = [
  'importar-plano',
  'adicionar-receitas',
  'atualizar-precos',
];

export function buildMcpServer(deps: ToolDeps): McpServer {
  const server = new McpServer(SERVER_INFO, {
    // Stateless with no event bus: never invite `subscriptions/listen` (an open SSE stream).
    capabilities: { tools: { listChanged: false }, prompts: { listChanged: false } },
  });
  registerContextTool(server, deps);
  registerPlanRulesTool(server, deps);
  registerLogTool(server, deps);
  registerRecipesTool(server, deps);
  registerBodyTool(server, deps);
  registerPricesTool(server, deps);
  registerImportarPlanoPrompt(server);
  registerAdicionarReceitasPrompt(server);
  registerAtualizarPrecosPrompt(server);
  return server;
}
