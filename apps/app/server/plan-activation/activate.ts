/**
 * The only production path that makes a plan version active (spec 023 AC9, AC11; safety 2): the
 * person's explicit tap on "Ativar plano". Only `routes/plan.ts` imports this module, and only
 * this module imports the domain `activateDraft`; a lint-style test enforces both. MCP never
 * reaches it.
 *
 * One transaction: read the caller's own history, let the domain decide, then write the changed
 * rows in the domain's order (superseded before activated). Each write is guarded: the superseded
 * row by id and `status = 'active'`, the activated row by id, `status = 'draft'` and the `rev` the
 * person reviewed. Content is never written, so the superseded plan stays byte-identical.
 */
import {
  activateDraft,
  daysBetween,
  isIsoDate,
  type Issue,
  type IsoDate,
  type PlanIssueCode,
  type PlanRulesVersion,
} from '@prato/domain';
import { isUniqueViolation } from '../db/errors.ts';
import type { Clock } from '../db/invites.ts';
import type { DraftRef } from '../plan-rules/parse.ts';
import {
  after,
  loadHistory,
  LostRace,
  matchesRef,
  openDraft,
  type PlanStoreDb,
} from '../plan-rules/store.ts';

export interface ActivateInput extends DraftRef {
  /** Defaults to `today`; never after it (ADR-026: activation is immediate). */
  readonly effectiveFrom?: string;
}

export type ActivateResult =
  | { readonly ok: true; readonly value: PlanRulesVersion }
  | {
      readonly ok: false;
      readonly error: 'notFound' | 'changed' | 'badDate' | 'corruptHistory';
    }
  | { readonly ok: false; readonly error: 'beforeActive'; readonly activeFrom: IsoDate }
  | {
      readonly ok: false;
      readonly error: 'invalid';
      readonly issues: readonly Issue<PlanIssueCode>[];
    };

type Failure = Exclude<ActivateResult, { ok: true }>;

const fail = (error: 'notFound' | 'changed' | 'badDate' | 'corruptHistory'): Failure => ({
  ok: false,
  error,
});

/** Activates the caller's open draft named by `input` (version and `rev`). */
export async function activateDraftFor(
  sdb: PlanStoreDb,
  clock: Clock,
  today: IsoDate,
  input: ActivateInput,
): Promise<ActivateResult> {
  const effectiveFrom = input.effectiveFrom ?? today;
  try {
    return await sdb.transaction(async (tx): Promise<ActivateResult> => {
      const history = await loadHistory(tx);
      const draft = openDraft(history);
      if (draft?.version !== input.version) return fail('notFound');
      if (!matchesRef(draft, input)) return fail('changed');
      if (!isIsoDate(effectiveFrom) || daysBetween(today, effectiveFrom) > 0)
        return fail('badDate');
      const at = after(clock(), draft.updatedAt).toISOString();
      const r = activateDraft(history, tx.scope.personId, { draftId: draft.id, effectiveFrom, at });
      if (!r.ok) {
        switch (r.error) {
          case 'invalid':
            return { ok: false, error: 'invalid', issues: r.issues ?? [] };
          case 'effectiveFromBeforeActive': {
            const activeFrom = history.find((v) => v.status === 'active')?.effectiveFrom;
            if (!activeFrom) return fail('corruptHistory');
            return { ok: false, error: 'beforeActive', activeFrom };
          }
          case 'badDate':
            return fail('badDate');
          case 'corruptHistory':
          case 'duplicateId':
            return fail('corruptHistory');
          case 'notFound':
          case 'notDraft':
          case 'personMismatch':
            return fail('notFound');
        }
      }
      let activated: PlanRulesVersion | undefined;
      for (const v of r.value.changed) {
        const updatedAt = new Date(v.updatedAt);
        const rows =
          v.status === 'superseded'
            ? await tx.own.update(
                'plan_rules_version',
                { status: 'superseded', updatedAt },
                (c, o) => o.and(o.eq(c.id, v.id), o.eq(c.status, 'active')),
              )
            : await tx.own.update(
                'plan_rules_version',
                {
                  status: 'active',
                  effectiveFrom: v.effectiveFrom,
                  activatedAt: new Date(at),
                  updatedAt,
                },
                (c, o) =>
                  o.and(
                    o.eq(c.id, v.id),
                    o.eq(c.status, 'draft'),
                    o.eq(c.updatedAt, new Date(input.rev)),
                  ),
              );
        if (rows.length !== 1) throw new LostRace();
        if (v.status === 'active') activated = v;
      }
      if (!activated) throw new Error('activateDraft activated nothing');
      return { ok: true, value: activated };
    });
  } catch (e) {
    if (e instanceof LostRace || isUniqueViolation(e)) return fail('changed');
    throw e;
  }
}
