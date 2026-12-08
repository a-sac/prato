/**
 * Plan digests (spec 022): the brief summary `plan_rules get` returns and the `plan` line of the
 * `context` digest. Pure and deterministic; reads only the given person's versions and never
 * renders a version id. Plan text appears only with `detail: 'full'`, inside JSON strings, so
 * multi-line notes stay escaped and never add lines (ADR-027), and `<`/`>` are written as JSON
 * `\u003c`/`\u003e`, so plan text can never open or close a tag in the host's tool-result
 * framing while `JSON.parse` still returns it unchanged (lossless get full → save_draft, ADR-077).
 */
import type { IsoDate } from '../dates';
import { toDraftInput } from './import';
import { effectiveTolerance } from './tolerance';
import {
  MACRO_KEYS,
  type MacroKey,
  type MacroTargets,
  type PlanRulesContent,
  type PlanRulesVersion,
  type PlanSource,
} from './types';
import { validatePlanRules, type PlanWarningCode } from './validate';
import { activeVersion, type VersionHistory } from './versions';

export const PLAN_DIGEST_VERSION = 1;

/** Each stated macro as `[min, max]`. */
export type DigestMacros = Readonly<Partial<Record<MacroKey, readonly [number, number]>>>;

export interface PlanVersionSummary {
  readonly version: number;
  readonly source: PlanSource;
  readonly basedOn: number | null;
  readonly effectiveFrom: IsoDate | null;
  readonly updatedAt: string;
  /** `estimated`: targets labelled `estimated` (not printed in the plan, ADR-037). */
  readonly counts: {
    readonly groups: number;
    readonly slots: number;
    readonly rules: number;
    readonly estimated: number;
  };
  readonly tolerancePct: number;
  readonly daily: { readonly rest: DigestMacros; readonly training?: DigestMacros };
  readonly warnings: readonly PlanWarningCode[];
}

export interface PlanRulesDigest {
  readonly active: (PlanVersionSummary & { readonly content: PlanRulesContent }) | null;
  readonly draft: (PlanVersionSummary & { readonly content: PlanRulesContent }) | null;
}

export interface ContextPlanLine {
  readonly active: { readonly version: number; readonly effectiveFrom: IsoDate | null } | null;
  readonly draft: { readonly version: number } | null;
}

function digestMacros(m: MacroTargets): DigestMacros {
  const out: Partial<Record<MacroKey, readonly [number, number]>> = {};
  for (const k of MACRO_KEYS) {
    const t = m[k];
    if (t) out[k] = [t.min, t.max];
  }
  return out;
}

function estimatedCount(c: PlanRulesContent): number {
  const n = (m: MacroTargets | undefined) =>
    m ? MACRO_KEYS.filter((k) => m[k]?.source === 'estimated').length : 0;
  return n(c.daily.rest) + n(c.daily.training) + c.slots.reduce((s, x) => s + n(x.targets), 0);
}

function summary(v: PlanRulesVersion): PlanVersionSummary & { content: PlanRulesContent } {
  const c = v.content;
  return {
    version: v.version,
    source: v.source,
    basedOn: v.basedOn,
    effectiveFrom: v.effectiveFrom,
    updatedAt: v.updatedAt,
    counts: {
      groups: c.groups.length,
      slots: c.slots.length,
      rules: c.rules.length,
      estimated: estimatedCount(c),
    },
    tolerancePct: effectiveTolerance(c),
    daily: {
      rest: digestMacros(c.daily.rest),
      ...(c.daily.training ? { training: digestMacros(c.daily.training) } : {}),
    },
    warnings: [...new Set(validatePlanRules(c).warnings.map((w) => w.code))],
    content: c,
  };
}

const draftOf = (history: VersionHistory, personId: string) =>
  history.find((v) => v.personId === personId && v.status === 'draft') ?? null;

/** The person's active version and open draft, summarised. Other people's versions are ignored. */
export function planRulesDigest(history: VersionHistory, personId: string): PlanRulesDigest {
  const active = activeVersion(history, personId);
  const draft = draftOf(history, personId);
  return { active: active && summary(active), draft: draft && summary(draft) };
}

/**
 * Compact single-line JSON; `full` adds each version's `content` in `save_draft` draft form
 * (`toDraftInput`: no labels, every non-dietitian target `estimated: true`), so Claude can edit it
 * and save it back without relabelling an estimate as dietitian-confirmed. No raw `<` or `>` ever
 * appears: they can only occur inside strings, where the JSON escapes are equivalent (ADR-077).
 */
export function renderPlanRulesDigest(d: PlanRulesDigest, detail: 'brief' | 'full'): string {
  const pick = (s: PlanRulesDigest['active']) => {
    if (!s) return s;
    const { content, ...rest } = s;
    return detail === 'full' ? { ...rest, content: toDraftInput(content) } : rest;
  };
  return JSON.stringify({ v: PLAN_DIGEST_VERSION, active: pick(d.active), draft: pick(d.draft) })
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e');
}

/** The `plan` line of the caller's `context` digest. */
export function contextPlanLine(history: VersionHistory, personId: string): ContextPlanLine {
  const active = activeVersion(history, personId);
  const draft = draftOf(history, personId);
  return {
    active: active && { version: active.version, effectiveFrom: active.effectiveFrom },
    draft: draft && { version: draft.version },
  };
}
