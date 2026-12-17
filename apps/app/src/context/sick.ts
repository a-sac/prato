/** Pure helpers for "Só para ti" → "Doente" (spec 029g). No React, no clock. */
import { CONTEXT_BOUNDS, addDays, applyPersonOps, daysBetween } from '@prato/domain';
import type { HouseholdOp, IsoDate, PersonContext, PersonOp, PrivateMode } from '@prato/domain';
import { rangeFormErrors } from './modes';
import type { ModeFormErrors } from './modes';

export type SickMode = Extract<PrivateMode, { kind: 'sick' }>;

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** `sick` modes that have not ended (`to >= today`), by `from` then `id`. `freeMeal` never shows. */
export function upcomingSick(modes: readonly PrivateMode[], today: IsoDate): readonly SickMode[] {
  return modes
    .filter((m): m is SickMode => m.kind === 'sick' && m.to >= today)
    .sort((a, b) => cmp(a.from, b.from) || cmp(a.id, b.id));
}

/** The create op: no id (the server mints it), so a create is not idempotent. */
export function sickOp(from: string, to: string): PersonOp {
  return { op: 'putPrivateMode', mode: { kind: 'sick', from, to } };
}

/** A trial `applyPersonOps` over the displayed document: `rangeOrder`, `rangeTooLong`, dates. */
export function sickFormErrors(context: PersonContext, op: PersonOp): ModeFormErrors {
  const trial = applyPersonOps(context, [op], { newId: () => 'trial' });
  return trial.ok ? {} : rangeFormErrors(trial.issues ?? []);
}

/**
 * The opt-in shared consequence (ADR-016): the caller at home for lunch and dinner and no time to
 * cook on every date of the period, in requests of at most `maxOps` ops. Carries no id, label or
 * reason, so the other member sees only the logistics.
 */
export function sharedSickOps(selfId: string, from: IsoDate, to: IsoDate): HouseholdOp[][] {
  const days = daysBetween(from, to);
  const ops: HouseholdOp[] = [
    { op: 'setAttendance', memberId: selfId, from, to, meals: ['lunch', 'dinner'], value: 'home' },
  ];
  for (let i = 0; i <= days; i++) {
    ops.push({ op: 'setBusy', memberId: selfId, date: addDays(from, i), minutes: 0 });
  }
  const chunks: HouseholdOp[][] = [];
  for (let i = 0; i < ops.length; i += CONTEXT_BOUNDS.maxOps) {
    chunks.push(ops.slice(i, i + CONTEXT_BOUNDS.maxOps));
  }
  return chunks;
}
