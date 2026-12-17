import { daysBetween, type IsoDate } from '../dates';
import { PLAN_FIT_BOUNDS as B } from './bounds';
import type {
  PlanFitKind,
  PlanFitMuted,
  PlanFitStatus,
  PlanFitSummary,
  PlanFitView,
} from './types';

/** `weeks` never grows past this in the digest (tokens; "a long time" is all Claude needs). */
export const PLAN_REVIEW_MAX_WEEKS = 52;

/** The brief `context` digest's `pending` entry (025d): codes and one count, never a number. */
export interface PlanReviewPending {
  readonly k: 'planReview';
  readonly why: readonly PlanFitKind[];
  /** Whole weeks the longest-standing raised kind has held (energy/protein: ≥ 3). */
  readonly weeks: number;
}

/** The `context` full-detail plan-fit part (025d): present even while muted. */
export interface PlanFitDigest {
  readonly kinds: readonly PlanFitKind[];
  readonly muted: PlanFitMuted | null;
  readonly summary: PlanFitSummary | null;
}

/**
 * Whole weeks a raised kind has held on `today`. An energy or protein kind was `above` for
 * `enterDays` days ending on `since`; a skipped slot for `slotWeeks` weeks, the last starting on
 * `since` and complete before it was evaluated.
 */
function heldWeeks(kind: PlanFitKind, since: IsoDate, today: IsoDate): number {
  const d = Math.max(0, daysBetween(since, today));
  return kind === 'slotOftenSkipped'
    ? B.slotWeeks - 1 + Math.floor(d / 7)
    : Math.floor((d + B.enterDays) / 7);
}

/**
 * The `pending.planReview` entry, only while the card is visible (not muted, something raised).
 * It suggests a conversation with the dietitian; it carries no plan value, estimate or gap.
 */
export function planReviewPending(
  status: PlanFitStatus,
  view: PlanFitView,
  today: IsoDate,
): PlanReviewPending | null {
  if (!view.visible || view.kinds.length === 0) return null;
  const weeks = status.kinds.reduce((m, k) => Math.max(m, heldWeeks(k.kind, k.since, today)), 0);
  return {
    k: 'planReview',
    why: [...view.kinds],
    weeks: Math.min(PLAN_REVIEW_MAX_WEEKS, weeks),
  };
}
