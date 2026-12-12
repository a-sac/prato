/**
 * Test-only: seeds an active plan version through the domain `activateDraft` (022 test plan), with
 * a fixed date and no `rev` check. Production activates only through `server/plan-activation/`
 * (023); `server/plan-activation/authority.test.ts` bans `activateDraft` elsewhere outside tests.
 */
import { activateDraft, type IsoDate, type PlanRulesContent } from '@prato/domain';
import type { ScopedDb } from '../scoped.ts';
import { loadHistory, saveDraftFor } from '../../plan-rules/store.ts';

export async function seedActivePlan(
  sdb: ScopedDb,
  content: PlanRulesContent,
  effectiveFrom: IsoDate,
  at = new Date('2026-01-01T09:00:00Z'),
): Promise<void> {
  const saved = await saveDraftFor(sdb, () => at, { content, source: 'manual' });
  if (!saved.ok) throw new Error(`seed save: ${saved.error}`);
  const history = await loadHistory(sdb);
  const draft = history.find((v) => v.status === 'draft');
  if (!draft) throw new Error('seed: no draft');
  const r = activateDraft(history, sdb.scope.personId, {
    draftId: draft.id,
    effectiveFrom,
    at: at.toISOString(),
  });
  if (!r.ok) throw new Error(`seed activate: ${r.error}`);
  await sdb.transaction(async (tx) => {
    for (const v of r.value.changed) {
      await tx.own.update(
        'plan_rules_version',
        {
          status: v.status,
          effectiveFrom: v.effectiveFrom,
          activatedAt: v.activatedAt === null ? null : new Date(v.activatedAt),
          updatedAt: new Date(v.updatedAt),
        },
        (c, o) => o.eq(c.id, v.id),
      );
    }
  });
}
