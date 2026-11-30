import { matchEquivalents } from '../foods/mapping';
import type { Food } from '../foods/types';
import { validateNutrients } from '../foods/validate';
import { PLAN_BOUNDS } from '../plan-rules/bounds';
import { slotsFor } from '../plan-rules/tolerance';
import { MACRO_KEYS, type DayType, type PlanRulesContent } from '../plan-rules/types';
import { validatePlanRules } from '../plan-rules/validate';
import type { Issue, Result } from '../result';
import {
  UNKNOWN_MACROS,
  addMacros,
  groupPortionProfile,
  markPartial,
  scaleMacros,
} from './compose';
import { toDerivedTarget } from './round';
import type {
  DerivedDay,
  DerivedMacros,
  DerivedSource,
  DerivedTargets,
  DerivedWarningCode,
} from './types';

export type DeriveError = 'invalidPlan' | 'invalidFood';

type Bounds = Readonly<Record<string, { readonly min: number; readonly max: number }>>;

function boundsWarnings(
  macros: DerivedMacros,
  path: string,
  bounds: Bounds,
  minKcal: number,
  undercount = false,
): Issue<DerivedWarningCode>[] {
  return MACRO_KEYS.flatMap((k) => {
    const v = macros[k];
    const b = bounds[k];
    if (v === null || b === undefined) return [];
    const t = toDerivedTarget(v, k);
    // A known undercount (a skipped slot) only checks the max: a low reading would imply a deficit.
    const lo = undercount ? -Infinity : k === 'kcal' ? Math.max(b.min, minKcal) : b.min;
    if (t.min >= lo && t.max <= b.max) return [];
    return [
      { code: 'derivedOutsideBounds', path: `${path}.${k}`, params: { min: t.min, max: t.max } },
    ];
  });
}

/**
 * Per-slot and daily macros for each day type, derived from the plan's exchange portions and food
 * composition. Re-validates the plan and every referenced food and fails closed. Never changes its
 * inputs and never returns plan content: the result sits next to the plan's own targets.
 */
export function deriveTargets(
  content: PlanRulesContent,
  foods: readonly Food[],
): Result<DerivedTargets, DeriveError> {
  const plan = validatePlanRules(content);
  if (!plan.ok) return { ok: false, error: 'invalidPlan', issues: plan.errors };

  // First occurrence wins for a duplicated id.
  const indexById = new Map<string, number>();
  const foodsById = new Map<string, Food>();
  foods.forEach((f, i) => {
    if (indexById.has(f.id)) return;
    indexById.set(f.id, i);
    foodsById.set(f.id, f);
  });
  const lookup = (foodId: string | undefined) =>
    foodId === undefined ? undefined : indexById.get(foodId);
  // Read-only: matchEquivalents returns copies with foodIds; the plan itself is untouched.
  const match = matchEquivalents(content.groups, foods);
  const referenced = new Set(
    match.groups.flatMap((g) => g.equivalents.map((e) => lookup(e.foodId))),
  );
  const foodIssues = foods.flatMap((f, i) =>
    referenced.has(i) ? validateNutrients(f.nutrients, `foods[${String(i)}].nutrients`).errors : [],
  );
  if (foodIssues.length > 0) return { ok: false, error: 'invalidFood', issues: foodIssues };

  const profiles = new Map(match.groups.map((g) => [g.id, groupPortionProfile(g, foodsById)]));
  const warnings: Issue<DerivedWarningCode>[] = match.issues.map(({ code, path }) => ({
    code,
    path,
  }));

  const slotMacros = content.slots.map((s, i): DerivedMacros | null => {
    if (s.exchanges.length === 0) {
      warnings.push({ code: 'slotWithoutExchanges', path: `slots[${String(i)}]` });
      return null;
    }
    return s.exchanges
      .map((x) => scaleMacros(profiles.get(x.groupId) ?? UNKNOWN_MACROS, x.portions))
      .reduce(addMacros);
  });

  const day = (dayType: DayType): DerivedDay => {
    const slots = slotsFor(content, dayType).map((s) => {
      const slotIndex = content.slots.indexOf(s);
      return { slotIndex, kind: s.kind, macros: slotMacros[slotIndex] ?? null };
    });
    const used = slots.flatMap((s) => (s.macros ? [s.macros] : []));
    const sum = used.length > 0 ? used.reduce(addMacros) : UNKNOWN_MACROS;
    return {
      dayType,
      slots: slots.map((s) => ({ ...s, macros: s.macros ?? UNKNOWN_MACROS })),
      daily: used.length < slots.length ? markPartial(sum) : sum,
      fallback: false,
    };
  };

  const rest = day('rest');
  const hasTraining = content.slots.some((s) => s.dayTypes.includes('training'));
  const training = hasTraining
    ? day('training')
    : { ...rest, dayType: 'training' as const, fallback: true };

  for (const d of hasTraining ? [rest, training] : [rest]) {
    d.slots.forEach((s, j) => {
      warnings.push(
        ...boundsWarnings(s.macros, `days.${d.dayType}.slots[${String(j)}]`, PLAN_BOUNDS.slot, 0),
      );
    });
    warnings.push(
      ...boundsWarnings(
        d.daily,
        `days.${d.dayType}.daily`,
        PLAN_BOUNDS.daily,
        PLAN_BOUNDS.lowDailyKcal,
        d.slots.some((s) => slotMacros[s.slotIndex] === null),
      ),
    );
  }

  const usedGroups = new Set(content.slots.flatMap((s) => s.exchanges.map((x) => x.groupId)));
  const sourceKeys = new Map<string, DerivedSource>();
  for (const g of match.groups) {
    if (!usedGroups.has(g.id)) continue;
    for (const e of g.equivalents) {
      const src = e.foodId === undefined ? undefined : foodsById.get(e.foodId)?.source;
      if (src)
        sourceKeys.set(JSON.stringify([src.source, src.version]), {
          source: src.source,
          version: src.version,
        });
    }
  }
  const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  const sources = [...sourceKeys.values()].sort(
    (a, b) => cmp(a.source, b.source) || cmp(a.version, b.version),
  );

  return {
    ok: true,
    value: {
      days: { rest, training },
      coverage: {
        equivalents: match.coverage.total,
        resolved: match.coverage.mapped,
        unresolvedPaths: match.coverage.unmappedPaths,
      },
      sources,
      warnings,
    },
  };
}
