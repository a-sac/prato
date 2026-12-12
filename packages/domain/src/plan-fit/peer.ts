import type { IsoDate } from '../dates';
import type { Facet } from '../household/visibility';
import type { PlanFitStatus } from './types';

/** The only kinds another household member may ever see (ADR-099). */
export const PEER_PLAN_FIT_KINDS = ['energyBelowEstimate', 'proteinBelowEstimate'] as const;
export type PeerPlanFitKind = (typeof PEER_PLAN_FIT_KINDS)[number];

/** What the other member may see of a person's plan fit when that person shares `goals`. */
export interface PeerPlanFit {
  readonly kinds: readonly { readonly kind: PeerPlanFitKind; readonly since: IsoDate }[];
}

const isPeerKind = (k: unknown): k is PeerPlanFitKind =>
  (PEER_PLAN_FIT_KINDS as readonly unknown[]).includes(k);

/**
 * The plan-fit status as another household member may see it (ADR-033: status counts as `goals`;
 * ADR-099). `null` unless `visible` (from `visibleFacets(viewer, subject, sharing)`) holds
 * `goals`. Even then it carries only the raised energy/protein kinds with `since`: never
 * `slotOftenSkipped` or a slot (derived from the person's meal logs, which `goals` does not cover,
 * so not even with `logs` shared), never the plan version, summary, estimate, method or a
 * percentage. Built field by field, so nothing else on the input can pass through.
 */
export function projectPlanFitForPeer(
  status: PlanFitStatus,
  visible: readonly Facet[],
): PeerPlanFit | null {
  if (!Array.isArray(visible) || !visible.includes('goals')) return null;
  const kinds: { kind: PeerPlanFitKind; since: IsoDate }[] = [];
  for (const k of status.kinds)
    if (isPeerKind(k.kind)) kinds.push({ kind: k.kind, since: k.since });
  return { kinds };
}
