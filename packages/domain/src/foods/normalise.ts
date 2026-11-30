import type { Result } from '../result';

/** NFD, strip combining marks, lower-case, fold punctuation and whitespace to single spaces. */
export function normaliseName(s: string): string {
  return s
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

export type Basis =
  { readonly grams: number } | { readonly ml: number; readonly densityGPerMl: number };

const positive = (n: number): boolean => Number.isFinite(n) && n > 0;

/** Rescale values given per `basis` to per 100 g. Null stays null. */
export function per100g<K extends string>(
  values: Readonly<Record<K, number | null>>,
  basis: Basis,
): Result<Record<K, number | null>, 'badBasis'> {
  let grams: number;
  if ('grams' in basis) {
    if (!positive(basis.grams)) return { ok: false, error: 'badBasis' };
    grams = basis.grams;
  } else {
    if (!positive(basis.ml) || !positive(basis.densityGPerMl))
      return { ok: false, error: 'badBasis' };
    grams = basis.ml * basis.densityGPerMl;
  }
  const factor = 100 / grams;
  const out = {} as Record<K, number | null>;
  for (const k of Object.keys(values) as K[]) {
    const v = values[k];
    out[k] = v === null ? null : v * factor;
  }
  return { ok: true, value: out };
}
