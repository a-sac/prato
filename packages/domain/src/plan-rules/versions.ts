import { daysBetween, isIsoDate, type IsoDate } from '../dates';
import type { Result } from '../result';
import type { PlanRulesContent, PlanRulesVersion, PlanSource } from './types';
import { validatePlanRules, type PlanIssueCode } from './validate';

export const VERSION_ERRORS = [
  'invalid',
  'notFound',
  'notDraft',
  'badDate',
  'effectiveFromBeforeActive',
  'personMismatch',
  'corruptHistory',
  'duplicateId',
] as const;
export type VersionError = (typeof VERSION_ERRORS)[number];

export type VersionHistory = readonly PlanRulesVersion[];

export interface VersionChange {
  /** The whole history after the change, in input order (a new draft is appended). */
  readonly history: VersionHistory;
  /** The versions to persist, in safe write order (superseded before activated). */
  readonly changed: readonly PlanRulesVersion[];
}

export type VersionResult = Result<VersionChange, VersionError, PlanIssueCode>;

const fail = (error: VersionError): VersionResult => ({ ok: false, error });

const ownOf = (history: VersionHistory, personId: string) =>
  history.filter((v) => v.personId === personId);

const repeats = (xs: readonly unknown[]) => new Set(xs).size !== xs.length;

/** Fails closed on anything 020's invariants forbid in this person's own versions. */
function corrupt(own: VersionHistory): boolean {
  const count = (s: PlanRulesVersion['status']) => own.filter((v) => v.status === s).length;
  return (
    count('active') > 1 ||
    count('draft') > 1 ||
    repeats(own.map((v) => v.version)) ||
    repeats(own.map((v) => v.id)) ||
    own.some((v) => v.status === 'active' && !isIsoDate(v.effectiveFrom))
  );
}

/** Another person's version uses `id` (and none of the caller's own does). */
const namesOther = (history: VersionHistory, own: VersionHistory, personId: string, id: string) =>
  !own.some((v) => v.id === id) && history.some((v) => v.personId !== personId && v.id === id);

/** Replaces matching versions in place; matches on id and person, so others are never touched. */
const replace = (history: VersionHistory, next: readonly PlanRulesVersion[]): VersionHistory =>
  history.map((v) => next.find((n) => n.id === v.id && n.personId === v.personId) ?? v);

/** The person's single active version; `null` when there is none or (malformed) more than one. */
export function activeVersion(history: VersionHistory, personId: string): PlanRulesVersion | null {
  const [only, ...more] = ownOf(history, personId).filter((v) => v.status === 'active');
  return only && more.length === 0 ? only : null;
}

/**
 * Saves valid content as the person's single open draft: replaces the open draft's content, or
 * creates the next version based on the active one. Never yields or edits a non-draft version.
 * Ids and timestamps are injected by the caller.
 */
export function saveDraft(
  history: VersionHistory,
  personId: string,
  input: {
    readonly id: string;
    readonly content: PlanRulesContent;
    readonly source: PlanSource;
    readonly at: string;
  },
): VersionResult {
  const own = ownOf(history, personId);
  if (corrupt(own)) return fail('corruptHistory');
  if (namesOther(history, own, personId, input.id)) return fail('personMismatch');
  const check = validatePlanRules(input.content);
  if (!check.ok) return { ok: false, error: 'invalid', issues: check.errors };
  const { content, source, at } = input;
  const draft = own.find((v) => v.status === 'draft');
  if (draft) {
    const next: PlanRulesVersion = { ...draft, content, source, updatedAt: at };
    return { ok: true, value: { history: replace(history, [next]), changed: [next] } };
  }
  if (own.some((v) => v.id === input.id)) return fail('duplicateId');
  const created: PlanRulesVersion = {
    id: input.id,
    personId,
    version: Math.max(0, ...own.map((v) => v.version)) + 1,
    status: 'draft',
    basedOn: activeVersion(own, personId)?.version ?? null,
    source,
    effectiveFrom: null,
    createdAt: at,
    updatedAt: at,
    activatedAt: null,
    content,
  };
  return { ok: true, value: { history: [...history, created], changed: [created] } };
}

/**
 * The only way a version becomes active: an explicit activation of the person's valid draft,
 * revalidated with today's rules. The previous active is superseded; neither content changes.
 */
export function activateDraft(
  history: VersionHistory,
  personId: string,
  input: { readonly draftId: string; readonly effectiveFrom: IsoDate; readonly at: string },
): VersionResult {
  const own = ownOf(history, personId);
  if (corrupt(own)) return fail('corruptHistory');
  const draft = own.find((v) => v.id === input.draftId);
  if (!draft)
    return fail(namesOther(history, own, personId, input.draftId) ? 'personMismatch' : 'notFound');
  if (draft.status !== 'draft') return fail('notDraft');
  const { effectiveFrom, at } = input;
  if (!isIsoDate(effectiveFrom)) return fail('badDate');
  const check = validatePlanRules(draft.content);
  if (!check.ok) return { ok: false, error: 'invalid', issues: check.errors };
  const current = activeVersion(own, personId);
  if (current?.effectiveFrom && daysBetween(current.effectiveFrom, effectiveFrom) < 0)
    return fail('effectiveFromBeforeActive');
  const activated: PlanRulesVersion = {
    ...draft,
    status: 'active',
    effectiveFrom,
    activatedAt: at,
    updatedAt: at,
  };
  const changed = current
    ? [{ ...current, status: 'superseded' as const, updatedAt: at }, activated]
    : [activated];
  return { ok: true, value: { history: replace(history, changed), changed } };
}
