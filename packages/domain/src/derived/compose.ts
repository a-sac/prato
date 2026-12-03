import type { Food, NutrientKey } from '../foods/types';
import { MACRO_KEYS, type Equivalent, type MacroKey } from '../plan-rules/types';
import type { DerivedMacros, DerivedValue } from './types';

/** Plan macro key to food nutrient key. Energy is the source's published value (ADR-015). */
export const MACRO_NUTRIENT: Readonly<Record<MacroKey, NutrientKey>> = {
  kcal: 'energyKcal',
  proteinG: 'proteinG',
  carbsG: 'carbsG',
  fatG: 'fatG',
  fibreG: 'fibreG',
};

type FoodLike = Pick<Food, 'nutrients'>;

const point = (x: number): DerivedValue => ({ lo: x, mid: x, hi: x, partial: false });
const byMacro = (f: (k: MacroKey) => DerivedValue | null): DerivedMacros =>
  Object.fromEntries(MACRO_KEYS.map((k) => [k, f(k)])) as Record<MacroKey, DerivedValue | null>;

/** Macros of `grams` of one food: points `g·v/100`, `null` where the food value is unknown. */
export function equivalentMacros(grams: number, food: FoodLike): DerivedMacros {
  return byMacro((k) => {
    const v = food.nutrients[MACRO_NUTRIENT[k]];
    return v === null ? null : point(v * (grams / 100));
  });
}

/**
 * One exchange portion per macro: min, unweighted mean and max over the equivalents whose
 * `foodId` resolves to a food with a value. `partial` when some equivalents don't; `null` when
 * none do. Bounds are per macro, not one joint food choice.
 */
export function groupPortionProfile(
  group: { readonly equivalents: readonly Equivalent[] },
  foodsById: ReadonlyMap<string, FoodLike>,
): DerivedMacros {
  const each = group.equivalents.map((e) => {
    const food = e.foodId === undefined ? undefined : foodsById.get(e.foodId);
    return food ? equivalentMacros(e.grams, food) : undefined;
  });
  return byMacro((k) => {
    const xs = each.flatMap((m) => (m?.[k] ? [m[k].mid] : []));
    if (xs.length === 0) return null;
    const lo = Math.min(...xs);
    const hi = Math.max(...xs);
    const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
    // Clamp float noise so that agreeing equivalents give lo === mid === hi.
    const mid = Math.min(hi, Math.max(lo, mean));
    return { lo, mid, hi, partial: xs.length < group.equivalents.length };
  });
}

/** The only place unknowns combine: unknown plus anything is unknown. */
export function addValues(a: DerivedValue | null, b: DerivedValue | null): DerivedValue | null {
  if (a === null || b === null) return null;
  return { lo: a.lo + b.lo, mid: a.mid + b.mid, hi: a.hi + b.hi, partial: a.partial || b.partial };
}

export function scaleValue(v: DerivedValue | null, k: number): DerivedValue | null {
  return v === null ? null : { lo: v.lo * k, mid: v.mid * k, hi: v.hi * k, partial: v.partial };
}

export function addMacros(a: DerivedMacros, b: DerivedMacros): DerivedMacros {
  return byMacro((k) => addValues(a[k], b[k]));
}

export function scaleMacros(m: DerivedMacros, k: number): DerivedMacros {
  return byMacro((key) => scaleValue(m[key], k));
}

export function markPartial(m: DerivedMacros): DerivedMacros {
  return byMacro((k) => {
    const v = m[k];
    return v === null ? null : { ...v, partial: true };
  });
}

export const UNKNOWN_MACROS: DerivedMacros = byMacro(() => null);
