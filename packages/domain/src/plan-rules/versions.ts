import { isIsoDate, type IsoDate } from '../dates';
import type { Result } from '../result';
import type { PlanRulesContent, PlanRulesVersion, PlanSource } from './types';
import { validatePlanRules, type PlanIssueCode } from './validate';

export type VersionHistory = readonly PlanRulesVersion[];

export type VersionError =
  | 'invalid'
  | 'notFound'
  | 'notDraft'
  | 'badDate'
  | 'effectiveFromBeforeActive'
  | 'personMismatch'
  | 'corruptHistory'
  | 'duplicateId';

export interface VersionChange {
  /** The whole history after the change. */
  readonly history: VersionHistory;
  /** The versions the caller must persist. */
  readonly changed: readonly PlanRulesVersion[];
}

export type VersionResult = Result<VersionChange, VersionError, PlanIssueCode>;

const fail = (error: VersionError): VersionResult => ({ ok: false, error });

const mine = (history: VersionHistory, personId: string) =>
  history.filter((v) => v.personId === personId);

/** More than one active or draft, or a repeated version number, for this person. */
function corrupt(history: VersionHistory, personId: string): boolean {
  const own = mine(history, personId);
  const nums = new Set(own.map((v) => v.version));
  const count = (s: PlanRulesVersion['status']) => own.filter((v) => v.status === s).length;
  return nums.size !== own.length || count('active') > 1 || count('draft') > 1;
}

const replace = (history: VersionHistory, next: readonly PlanRulesVersion[]): VersionHistory =>
  history.map((v) => next.find((n) => n.id === v.id) ?? v);

/** The person's active plan version, if any. */
export function activeVersion(history: VersionHistory, personId: string): PlanRulesVersion | null {
  return mine(history, personId).find((v) => v.status === 'active') ?? null;
}

/**
 * Saves valid content as the person's single open draft: creates it (next number, based on the
 * active version) or overwrites the existing draft's content. Never touches non-draft versions.
 */
export function saveDraft(
  history: VersionHistory,
  personId: string,
  input: { id: string; content: PlanRulesContent; source: PlanSource; at: string },
): VersionResult {
  if (corrupt(history, personId)) return fail('corruptHistory');
  const check = validatePlanRules(input.content);
  if (!check.ok) return { ok: false, error: 'invalid', issues: check.errors };
  const own = mine(history, personId);
  const draft = own.find((v) => v.status === 'draft');
  const { content, source, at } = input;
  if (draft) {
    const next: PlanRulesVersion = { ...draft, content, source, updatedAt: at };
    return { ok: true, value: { history: replace(history, [next]), changed: [next] } };
  }
  if (history.some((v) => v.id === input.id)) return fail('duplicateId');
  const created: PlanRulesVersion = {
    id: input.id,
    personId,
    version: Math.max(0, ...own.map((v) => v.version)) + 1,
    status: 'draft',
    basedOn: activeVersion(history, personId)?.version ?? null,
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
 * The only way a version becomes active: an explicit activation of the person's valid draft.
 * The previous active version is superseded; neither content changes.
 */
export function activateDraft(
  history: VersionHistory,
  personId: string,
  input: { draftId: string; effectiveFrom: IsoDate; at: string },
): VersionResult {
  const draft = history.find((v) => v.id === input.draftId);
  if (!draft) return fail('notFound');
  if (draft.personId !== personId) return fail('personMismatch');
  if (corrupt(history, personId)) return fail('corruptHistory');
  if (draft.status !== 'draft') return fail('notDraft');
  if (!isIsoDate(input.effectiveFrom)) return fail('badDate');
  const check = validatePlanRules(draft.content);
  if (!check.ok) return { ok: false, error: 'invalid', issues: check.errors };
  const current = activeVersion(history, personId);
  if (current?.effectiveFrom != null && input.effectiveFrom < current.effectiveFrom)
    return fail('effectiveFromBeforeActive');
  const { effectiveFrom, at } = input;
  const changed: PlanRulesVersion[] = [
    { ...draft, status: 'active', effectiveFrom, activatedAt: at, updatedAt: at },
  ];
  if (current) changed.push({ ...current, status: 'superseded', updatedAt: at });
  return { ok: true, value: { history: replace(history, changed), changed } };
}
