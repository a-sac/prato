import type { BriefSample, ToolDefinition } from './tokens.ts';

/**
 * Spec 013 replaces these bodies with an in-memory MCP client: `tools/list`, and each action
 * called with `detail` omitted against synthetic fixtures. Never hand-copy definitions here.
 */
export function listToolDefinitions(): Promise<ToolDefinition[]> {
  return Promise.resolve([]);
}

export function briefSamples(): Promise<BriefSample[]> {
  return Promise.resolve([]);
}
