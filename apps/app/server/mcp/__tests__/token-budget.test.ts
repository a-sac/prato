import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { countTokens } from 'gpt-tokenizer/encoding/cl100k_base';
import { RECIPE_INPUT_SHAPE, USAGE_BYTES_PER_TOKEN } from '@prato/domain';
import { PROMPT_NAMES, TOOL_ACTIONS, TOOL_NAMES } from '../server.ts';
import {
  briefSamples,
  fullSamples,
  leftoverWeekSamples,
  listPromptNames,
  listToolDefinitions,
  maxPlanFit,
  planFitSamples,
} from './budget-sources.ts';
import {
  BRIEF_BUDGET,
  TOOL_DEFS_BUDGET,
  estimateTokens,
  missingBriefSamples,
  type BriefSample,
  type ToolDefinition,
} from './tokens.ts';

/** Spec 013b: the `context` brief is at most 500 tokens, leaving room for later digest fields. */
const CONTEXT_BRIEF_BUDGET = 500;
/** 025h: `context` full (30 max-size supplement entries) is not a brief; a loose ceiling. */
const CONTEXT_FULL_BUDGET = 2500;
/**
 * 025d: the full-detail `planFit` part on its own (a max-size summary). The spec estimated 450;
 * the summary's 1,400-character cap (025c) measures about 620 tokens, as its digits and dates
 * tokenize densely (ADR-104). Full detail is on request only.
 */
const PLAN_FIT_FULL_BUDGET = 650;

const tool = (name: string, actions?: string[]): ToolDefinition => ({
  name,
  description: 'd',
  inputSchema: actions ? { properties: { action: { enum: actions } } } : { properties: {} },
});

describe('MCP token budget (CLAUDE.md rule 3)', () => {
  it('tool definitions stay within budget', async () => {
    const defs = await listToolDefinitions();
    expect(estimateTokens(JSON.stringify(defs))).toBeLessThanOrEqual(TOOL_DEFS_BUDGET);
  });

  it('the plan_rules definition stays within 350 tokens (022)', async () => {
    const def = (await listToolDefinitions()).find((d) => d.name === 'plan_rules');
    expect(def).toBeDefined();
    expect(estimateTokens(JSON.stringify(def))).toBeLessThanOrEqual(350);
  });

  it('the recipes definition stays within 350 tokens (035a3)', async () => {
    const def = (await listToolDefinitions()).find((d) => d.name === 'recipes');
    expect(def).toBeDefined();
    expect(estimateTokens(JSON.stringify(def))).toBeLessThanOrEqual(350);
  });

  it('the recipe input shape stays within 340 tokens (035a AC2)', () => {
    expect(estimateTokens(RECIPE_INPUT_SHAPE)).toBeLessThanOrEqual(340);
  });

  it('the log definition stays within 280 tokens (025h, ADR-088)', async () => {
    const def = (await listToolDefinitions()).find((d) => d.name === 'log');
    expect(def).toBeDefined();
    expect(estimateTokens(JSON.stringify(def))).toBeLessThanOrEqual(280);
  });

  it('the body definition stays within 260 tokens (025b3, ADR-107)', async () => {
    const def = (await listToolDefinitions()).find((d) => d.name === 'body');
    expect(def).toBeDefined();
    expect(estimateTokens(JSON.stringify(def))).toBeLessThanOrEqual(260);
  });

  it('the body status brief stays within 250 tokens with every flag (025b3)', async () => {
    const samples = (await briefSamples()).filter((s) => s.label.startsWith('body.status'));
    expect(samples.map((s) => s.label)).toEqual(['body.status', 'body.status.max']);
    for (const s of samples) expect(estimateTokens(s.text), s.label).toBeLessThanOrEqual(250);
  });

  it('every brief sample stays within budget', async () => {
    for (const s of await briefSamples()) {
      expect(estimateTokens(s.text), s.label).toBeLessThanOrEqual(BRIEF_BUDGET);
    }
  });

  it('a week with leftovers, meals ahead and carried leftovers keeps every brief within budget (032e)', async () => {
    const samples = await leftoverWeekSamples();
    expect(samples.map((s) => s.label)).toEqual([
      'context.week-leftovers',
      'prices.estimate.week-leftovers',
    ]);
    for (const s of samples)
      expect(estimateTokens(s.text), s.label).toBeLessThanOrEqual(BRIEF_BUDGET);
    // The week's leftover links (`cooksFor`, `leftoverOf`, `carryIn`) never reach a brief.
    for (const s of samples) expect(s.text).not.toMatch(/cooksFor|leftoverOf|carryIn|"ahead"/);
  });

  it('context detail "full" with 30 max-size supplement entries stays within 2,500 tokens (025h)', async () => {
    const [full] = await fullSamples();
    expect(full?.label).toBe('context.full');
    expect(estimateTokens(full?.text ?? '')).toBeLessThanOrEqual(CONTEXT_FULL_BUDGET);
  });

  it('the context brief with a max pending.planReview stays within 500 tokens (025d)', async () => {
    const { brief } = await planFitSamples();
    expect(brief.text).toContain('"pending":[{"k":"planReview"');
    expect(estimateTokens(brief.text)).toBeLessThanOrEqual(CONTEXT_BRIEF_BUDGET);
  });

  it('context full with a max planFit adds at most 650 tokens to the full ceiling (025d)', async () => {
    const { full } = await planFitSamples();
    // The worst case carries both 30 max-size supplement entries and a max planFit.
    expect(estimateTokens(full.text)).toBeLessThanOrEqual(
      CONTEXT_FULL_BUDGET + PLAN_FIT_FULL_BUDGET,
    );
    expect(estimateTokens(JSON.stringify(maxPlanFit()))).toBeLessThanOrEqual(PLAN_FIT_FULL_BUDGET);
  });

  it('the context digest stays within its own 500-token budget at max fixture sizes (013b)', async () => {
    const context = (await briefSamples()).find((s) => s.label === 'context');
    expect(context).toBeDefined();
    expect(estimateTokens(context?.text ?? '')).toBeLessThanOrEqual(CONTEXT_BRIEF_BUDGET);
  });

  it('the worst-case-script context digest (astral CJK, emoji, markup) stays within 500 tokens (013b)', async () => {
    const worst = (await briefSamples()).find((s) => s.label === 'context.worst-case');
    expect(worst).toBeDefined();
    expect(estimateTokens(worst?.text ?? '')).toBeLessThanOrEqual(CONTEXT_BRIEF_BUDGET);
  });

  it('the all-markup context digest (every character escaped) stays within 500 tokens (013b)', async () => {
    const markup = (await briefSamples()).find((s) => s.label === 'context.worst-case-markup');
    expect(markup).toBeDefined();
    const n = estimateTokens(markup?.text ?? '');
    expect(n).toBeLessThanOrEqual(CONTEXT_BRIEF_BUDGET);
    expect(n).toBeLessThanOrEqual(BRIEF_BUDGET);
  });

  it('every tool and action has a brief sample', async () => {
    expect(missingBriefSamples(await listToolDefinitions(), await briefSamples())).toEqual([]);
  });

  describe('registry drift (015a AC1)', () => {
    it('TOOL_ACTIONS equals the live tools/list, action enums included', async () => {
      const defs = await listToolDefinitions();
      expect(defs.map((d) => d.name).sort()).toEqual(Object.keys(TOOL_ACTIONS).sort());
      expect([...TOOL_NAMES].sort()).toEqual(Object.keys(TOOL_ACTIONS).sort());
      for (const d of defs) {
        const action = d.inputSchema.properties?.action as { enum?: unknown } | undefined;
        const live = Array.isArray(action?.enum) ? action.enum.map(String) : [];
        expect([...live].sort(), d.name).toEqual([...(TOOL_ACTIONS[d.name] ?? [])].sort());
      }
    });
    it('PROMPT_NAMES equals the live prompts/list', async () => {
      expect([...(await listPromptNames())].sort()).toEqual([...PROMPT_NAMES].sort());
    });
  });

  describe('usage calibration (015a AC3)', () => {
    const bytesEstimate = (text: string) =>
      Math.ceil(new TextEncoder().encode(text).length / USAGE_BYTES_PER_TOKEN);
    const within = (text: string, label: string) => {
      const ratio = bytesEstimate(text) / estimateTokens(text);
      expect(ratio, label).toBeGreaterThanOrEqual(0.8);
      expect(ratio, label).toBeLessThanOrEqual(1.5);
    };
    it('fixes the constant', () => {
      expect(USAGE_BYTES_PER_TOKEN).toBe(2.5);
    });
    it('the byte estimate tracks the CI estimate on brief samples and the definitions', async () => {
      for (const s of await briefSamples()) {
        if (!s.label.includes('worst-case') && !s.label.endsWith('.empty')) within(s.text, s.label);
      }
      within(JSON.stringify(await listToolDefinitions()), 'tool definitions');
    });
  });

  describe('self-tests', () => {
    it('flags oversized definitions', () => {
      const big = [{ ...tool('x'), description: 'palavra '.repeat(3000) }];
      expect(estimateTokens(JSON.stringify(big))).toBeGreaterThan(TOOL_DEFS_BUDGET);
    });
    it('flags oversized brief samples', () => {
      expect(estimateTokens('palavra '.repeat(1000))).toBeGreaterThan(BRIEF_BUDGET);
    });
    it('reports tools and actions without samples', () => {
      const tools = [tool('context'), tool('plan', ['get', 'patch'])];
      expect(missingBriefSamples(tools, [])).toEqual(['context', 'plan.get', 'plan.patch']);
      const some: BriefSample[] = [
        { label: 'context', text: '' },
        { label: 'plan.get', text: '' },
      ];
      expect(missingBriefSamples(tools, some)).toEqual(['plan.patch']);
    });
  });

  describe('properties', () => {
    it('estimateTokens is a non-negative integer, 0 for empty, >= raw count', () => {
      expect(estimateTokens('')).toBe(0);
      fc.assert(
        fc.property(fc.string(), (s) => {
          const n = estimateTokens(s);
          expect(Number.isInteger(n) && n >= 0).toBe(true);
          expect(n).toBeGreaterThanOrEqual(countTokens(s));
        }),
      );
    });
    it('missingBriefSamples is empty iff every label is covered', () => {
      const names = fc.uniqueArray(fc.stringMatching(/^[a-z]{1,6}$/), { maxLength: 4 });
      const acts = fc.uniqueArray(fc.stringMatching(/^[a-z]{1,6}$/), { maxLength: 3 });
      fc.assert(
        fc.property(names, acts, fc.boolean(), (ns, as, dropOne) => {
          const tools = ns.map((n) => tool(n, as.length > 0 ? as : undefined));
          const labels = ns.flatMap((n) => (as.length > 0 ? as.map((a) => `${n}.${a}`) : [n]));
          const kept = dropOne ? labels.slice(1) : labels;
          const missing = missingBriefSamples(
            tools,
            kept.map((label) => ({ label, text: '' })),
          );
          expect(missing.length === 0).toBe(!dropOne || labels.length === 0);
        }),
      );
    });
  });
});

describe('prices (063)', () => {
  it('the prices definition stays within 330 tokens (063)', async () => {
    const def = (await listToolDefinitions()).find((d) => d.name === 'prices');
    expect(def).toBeDefined();
    expect(estimateTokens(JSON.stringify(def))).toBeLessThanOrEqual(330);
  });

  it('has the spec samples, each within 800 tokens', async () => {
    const samples = (await briefSamples()).filter((s) => s.label.startsWith('prices.'));
    expect(samples.map((s) => s.label).sort()).toEqual(
      [
        'prices.estimate',
        'prices.estimate.empty',
        'prices.estimate.worst-case',
        'prices.estimate.worst-case-markup',
        'prices.estimate.week-leftovers',
        'prices.record',
        'prices.record.errors',
        'prices.record.shape',
        'prices.stale',
        'prices.stale.worst-case',
        'prices.stale.worst-case-markup',
      ].sort(),
    );
    for (const s of samples) expect(estimateTokens(s.text), s.label).toBeLessThanOrEqual(800);
  });
});
