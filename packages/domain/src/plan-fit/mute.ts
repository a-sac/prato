import { addDays, type IsoDate } from '../dates';
import type { Result } from '../result';
import { PLAN_FIT_BOUNDS as B } from './bounds';
import {
  PLAN_FIT_KINDS,
  type PlanFitAction,
  type PlanFitKind,
  type PlanFitPrefs,
  type PlanFitStatus,
  type PlanFitView,
} from './types';

/** On by default, nothing acknowledged (owner decision Q4). */
export const DEFAULT_PLAN_FIT_PREFS: PlanFitPrefs = { enabled: true, ack: null };

/** The distinct raised kinds, in `PLAN_FIT_KINDS` order. */
export function raisedKinds(status: PlanFitStatus): PlanFitKind[] {
  const set = new Set(status.kinds.map((k) => k.kind));
  return PLAN_FIT_KINDS.filter((k) => set.has(k));
}

/**
 * What the app and Claude show. `snoozed` holds while `today < until`; `reviewed` holds while the
 * plan version is unchanged and no new kind is raised. Snooze and review only mute something.
 */
export function planFitView(
  status: PlanFitStatus,
  prefs: PlanFitPrefs,
  today: IsoDate,
): PlanFitView {
  const kinds = raisedKinds(status);
  const since = status.kinds.reduce<IsoDate | null>(
    (m, k) => (m === null || k.since < m ? k.since : m),
    null,
  );
  const ack = prefs.ack;
  let muted: PlanFitView['muted'] = null;
  if (!prefs.enabled) muted = 'disabled';
  else if (kinds.length > 0 && ack?.kind === 'snooze' && today < ack.until) muted = 'snoozed';
  else if (
    kinds.length > 0 &&
    ack?.kind === 'reviewed' &&
    ack.planVersion === status.planVersion &&
    kinds.every((k) => ack.kinds.includes(k))
  )
    muted = 'reviewed';
  return { visible: kinds.length > 0 && muted === null, kinds, since, muted };
}

export function applyPlanFitAction(
  prefs: PlanFitPrefs,
  action: PlanFitAction,
  ctx: { readonly today: IsoDate; readonly status: PlanFitStatus },
): Result<PlanFitPrefs, 'nothingToAck'> {
  switch (action) {
    case 'snooze':
      return {
        ok: true,
        value: { ...prefs, ack: { kind: 'snooze', until: addDays(ctx.today, B.snoozeDays) } },
      };
    case 'reviewed': {
      const kinds = raisedKinds(ctx.status);
      const planVersion = ctx.status.planVersion;
      if (kinds.length === 0 || planVersion === null) return { ok: false, error: 'nothingToAck' };
      return { ok: true, value: { ...prefs, ack: { kind: 'reviewed', planVersion, kinds } } };
    }
    case 'enable':
      return { ok: true, value: { ...prefs, enabled: true } };
    case 'disable':
      return { ok: true, value: { ...prefs, enabled: false } };
  }
}
