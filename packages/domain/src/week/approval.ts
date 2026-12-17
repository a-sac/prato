import type { PersonId } from '../context/types';
import type { IsoDate } from '../dates';
import type { EditKind, WeekDoc, WeekStatus } from './types';

type Approval = Pick<WeekDoc, 'approvedBy' | 'approvedAt'>;

const allApproved = (doc: Approval, memberIds: readonly PersonId[]): boolean =>
  memberIds.length > 0 && memberIds.every((id) => doc.approvedBy.includes(id));

/** `aprovada` once every member approved (spec 033 AC7); it then stays, even after an undo. */
export function weekStatus(doc: Approval, memberIds: readonly PersonId[]): WeekStatus {
  return doc.approvedAt !== null || allApproved(doc, memberIds) ? 'aprovada' : 'proposta';
}

/**
 * Sets one member's approval (the caller's own; the route takes no member id). A non-member is
 * ignored. `approvedBy` keeps membership order; `approvedAt` is set the first time all approved.
 */
export function setApproval<T extends Approval>(
  doc: T,
  memberIds: readonly PersonId[],
  memberId: PersonId,
  approved: boolean,
  today: IsoDate,
): T {
  if (!memberIds.includes(memberId)) return doc;
  const approvedBy = memberIds.filter((id) =>
    id === memberId ? approved : doc.approvedBy.includes(id),
  );
  const next = { ...doc, approvedBy };
  return doc.approvedAt === null && allApproved(next, memberIds)
    ? { ...next, approvedAt: today }
    : next;
}

/**
 * Approvals after `editor` changed the week (spec 033 AC7): while it is a proposal, a change to a
 * shared cell clears every other member's approval (they have not seen it); a change to one's own
 * cells or personal meals clears nothing. An approved week (as `weekStatus` reads it) keeps its
 * approvals.
 */
export function afterEdit<T extends Approval>(
  doc: T,
  memberIds: readonly PersonId[],
  editor: PersonId,
  kind: EditKind,
): T {
  if (kind !== 'shared' || weekStatus(doc, memberIds) === 'aprovada') return doc;
  const approvedBy = doc.approvedBy.filter((id) => id === editor);
  return approvedBy.length === doc.approvedBy.length ? doc : { ...doc, approvedBy };
}
