/**
 * Brief MCP digests for the `recipes` tool (spec 035a AC4/AC6). Pure. Issues carry codes, paths and
 * numbers only, never recipe text.
 */
import type { Issue } from '../result';
import type { Sensitivity } from '../sensitivities';
import { RECIPE_INPUT_SHAPE } from './input';

/** What one `add` item came to, before the digest. */
export type AddItemResult =
  | { readonly ok: true; readonly contains: readonly Sensitivity[] }
  | { readonly ok: false; readonly error: 'invalid'; readonly issues: readonly Issue[] }
  | { readonly ok: false; readonly error: 'nameTaken' | 'limit' };

export interface DigestIssue {
  readonly code: string;
  readonly path: string;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
}

export type AddDigestItem =
  | { readonly i: number; readonly ok: true; readonly contains: readonly Sensitivity[] }
  | {
      readonly i: number;
      readonly ok: false;
      readonly error: 'invalid';
      readonly issues: readonly DigestIssue[];
      readonly more?: number;
    }
  | { readonly i: number; readonly ok: false; readonly error: 'nameTaken' | 'limit' };

export interface AddDigest {
  /** True when at least one recipe was added (the tool's `isError` is its negation). */
  readonly ok: boolean;
  readonly added: number;
  readonly failed: number;
  readonly results: readonly AddDigestItem[];
  /** `RECIPE_INPUT_SHAPE`, when any issue is `badShape` or `unknownKey`. */
  readonly shape?: string;
}

export interface IssueCap {
  /** Issues per response without the shape. */
  readonly maxIssues: number;
  /** Issues per response when it carries the shape. */
  readonly withShape: number;
}

const SHAPE_CODES: readonly string[] = ['badShape', 'unknownKey'];
const PARAMS = ['min', 'max', 'step'] as const;

function digestIssue(issue: Issue): DigestIssue {
  const out: { code: string; path: string; min?: number; max?: number; step?: number } = {
    code: issue.code,
    path: issue.path,
  };
  for (const k of PARAMS) {
    const v = issue.params?.[k];
    if (typeof v === 'number') out[k] = v;
  }
  return out;
}

/** The `add` response: results in item order, issues capped in item order (AC6). */
export function addDigest(items: readonly AddItemResult[], cap: IssueCap): AddDigest {
  const withShape = items.some(
    (r) => !r.ok && r.error === 'invalid' && r.issues.some((x) => SHAPE_CODES.includes(x.code)),
  );
  let budget = withShape ? cap.withShape : cap.maxIssues;
  let added = 0;
  const results = items.map((r, i): AddDigestItem => {
    if (r.ok) {
      added += 1;
      return { i, ok: true, contains: r.contains };
    }
    if (r.error !== 'invalid') return { i, ok: false, error: r.error };
    const kept = r.issues.slice(0, Math.max(0, budget)).map(digestIssue);
    budget -= kept.length;
    const more = r.issues.length - kept.length;
    return more > 0
      ? { i, ok: false, error: 'invalid', issues: kept, more }
      : { i, ok: false, error: 'invalid', issues: kept };
  });
  return {
    ok: added > 0,
    added,
    failed: items.length - added,
    results,
    ...(withShape ? { shape: RECIPE_INPUT_SHAPE } : {}),
  };
}
