/**
 * INSA build decision and pinned constants (spec 021b). Domain-free and network-free, so
 * `vercel-output.ts` and `smoke-output.ts` can import it under plain `node`.
 */

export const INSA_VERSION = '7.1-2026';
export const INSA_SHA256 = '155d233b6e16e21848d766bb9a13c1965b8c990b6cd8e69e3f39f4df75c066ca';
export const INSA_ATTRIBUTION =
  'Fonte: Base de Dados da Composição de Alimentos. Instituto Nacional de Saúde Doutor Ricardo Jorge, I. P.- INSA. v 7.1 - 2026';
/** Relative to the repository root; gitignored. */
export const INSA_OUT = '.cache/foods/insa-tca-7.1-2026.json';

export type InsaBuildDecision =
  | { readonly kind: 'local' }
  | { readonly kind: 'fetch' }
  | { readonly kind: 'fail'; readonly code: 'envUnknown' };

export function decideInsaBuild(env: {
  readonly VERCEL?: string | undefined;
  readonly VERCEL_ENV?: string | undefined;
}): InsaBuildDecision {
  if (env.VERCEL !== '1' || env.VERCEL_ENV === 'development') return { kind: 'local' };
  if (env.VERCEL_ENV === 'production' || env.VERCEL_ENV === 'preview') return { kind: 'fetch' };
  return { kind: 'fail', code: 'envUnknown' };
}
