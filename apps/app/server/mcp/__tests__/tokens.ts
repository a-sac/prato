import { countTokens } from 'gpt-tokenizer/encoding/cl100k_base';

/** Test-only. Never import from server code: it must not be bundled. */
export const CLAUDE_FACTOR = 1.3;
export const TOOL_DEFS_BUDGET = 2500;
export const BRIEF_BUDGET = 800;

export interface ToolDefinition {
  name: string;
  title?: string;
  description: string;
  inputSchema: { properties?: Record<string, unknown> } & Record<string, unknown>;
  annotations?: Record<string, unknown>;
}

export interface BriefSample {
  label: string;
  text: string;
}

/** Conservative proxy for Claude's tokenizer: cl100k count x 1.3 (ADR-014). */
export function estimateTokens(text: string): number {
  return Math.ceil(countTokens(text) * CLAUDE_FACTOR);
}

/** Labels (`tool` or `tool.action`) that lack a brief sample. */
export function missingBriefSamples(tools: ToolDefinition[], samples: BriefSample[]): string[] {
  const have = new Set(samples.map((s) => s.label));
  const missing: string[] = [];
  for (const tool of tools) {
    const action = tool.inputSchema.properties?.action as { enum?: unknown } | undefined;
    const actions = Array.isArray(action?.enum) ? action.enum.map(String) : [];
    const labels = actions.length > 0 ? actions.map((a) => `${tool.name}.${a}`) : [tool.name];
    if (!have.has(tool.name) && actions.length === 0) missing.push(tool.name);
    else if (actions.length > 0) {
      for (const l of labels) if (!have.has(l)) missing.push(l);
    }
  }
  return missing;
}
