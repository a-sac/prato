import type { Issue, Result } from '../result';
import { DEFAULT_PORTION_PREF, PREF_SCALES, SERVING_BOUNDS } from './bounds';
import type { PortionPref, ServingIssueCode } from './types';
import { scaleIssues } from './validate';

/**
 * Strict write-side check of a person's usual portion (031b): a plain object with exactly one key,
 * `scale`, a finite number on the `PREF_SCALES` grid. Anything else is `INVALID_PORTION`.
 */
export function parsePortionPref(
  input: unknown,
): Result<PortionPref, 'INVALID_PORTION', ServingIssueCode> {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return { ok: false, error: 'INVALID_PORTION', issues: [{ code: 'outOfBounds', path: '' }] };
  }
  const keys = Object.keys(input);
  const scale = (input as Record<string, unknown>).scale;
  if (keys.length !== 1 || keys[0] !== 'scale') {
    return { ok: false, error: 'INVALID_PORTION', issues: [{ code: 'outOfBounds', path: '' }] };
  }
  if (typeof scale !== 'number') {
    return { ok: false, error: 'INVALID_PORTION', issues: [{ code: 'notFinite', path: 'scale' }] };
  }
  const { min, max } = SERVING_BOUNDS.pref;
  const issues: Issue<ServingIssueCode>[] = scaleIssues(scale, 'scale', PREF_SCALES, min, max);
  return issues.length === 0
    ? { ok: true, value: { scale } }
    : { ok: false, error: 'INVALID_PORTION', issues };
}

/** Total read-side mapping of a stored value: on the grid it is kept, anything else is the default. */
export function toPortionPref(raw: unknown): PortionPref {
  return typeof raw === 'number' && PREF_SCALES.includes(raw)
    ? { scale: raw }
    : DEFAULT_PORTION_PREF;
}
