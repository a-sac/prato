/**
 * Trusted planner capability (spec 033b, ADR-067). The only module that reads every household
 * member's planning constraints (active plan rules, usual portion, stored person week docs) and
 * writes every member's `week_plan_person` row of a generated week. Routes reach it through
 * `sdb.weekPlanning`; it is never on `McpScopedDb` (until 035) and its read result is branded and
 * refuses JSON serialisation, so it cannot be returned to a client by accident.
 */
import {
  defaultEater,
  type Eater,
  type IsoDate,
  loadPersonWeekDoc,
  type PersonId,
  type PersonWeekDoc,
  type PlanRulesContent,
  type PortionPref,
  toPortionPref,
  validatePlanRules,
  type WeekDoc,
} from '@prato/domain';
import { and, eq, inArray } from 'drizzle-orm';
import { isUniqueViolation } from './errors.ts';
import { person, planRulesVersion, weekPlan, weekPlanPerson } from './schema.ts';
import { type Scope, ScopeViolation } from './scoped.ts';
import type { Db } from './types.ts';

declare const constraintsBrand: unique symbol;

/**
 * Every member's planning inputs, in membership order (owner first). **Server-only**: holds other
 * members' private data; `JSON.stringify` on it throws.
 */
export type WeekConstraints = Readonly<{
  memberIds: readonly PersonId[];
  eaters: readonly Eater[];
  /** Each member's usual portion (031b), used for no-plan servings. */
  prefs: Readonly<Record<PersonId, PortionPref>>;
  /** Each member's stored person doc of this week, `null` when none is stored. */
  personalByMember: Readonly<Record<PersonId, PersonWeekDoc | null>>;
}> & { readonly [constraintsBrand]: true };

export type SaveGeneratedResult =
  { readonly ok: true; readonly rev: number } | { readonly ok: false; readonly code: 'stale' };

export interface WeekPlanning {
  constraints(start: IsoDate): Promise<WeekConstraints>;
  /**
   * Stores a generated week in one transaction: the household doc (insert when `expectRev` is
   * `null`, else compare-and-swap on `rev`) and every member's person doc, replacing all person rows
   * of the week. A person id outside the household throws `ScopeViolation` before any SQL.
   */
  saveGenerated(
    start: IsoDate,
    expectRev: number | null,
    household: WeekDoc,
    persons: Readonly<Record<PersonId, PersonWeekDoc>>,
  ): Promise<SaveGeneratedResult>;
}

/** A stored plan or person week doc that fails its loader. Codes only, never values or paths. */
export class StoredWeekInvalid extends Error {
  override readonly name = 'StoredWeekInvalid';
  readonly codes: readonly string[];
  constructor(codes: readonly string[]) {
    super('week_doc_invalid');
    this.codes = [...new Set(codes)].sort();
  }
}

class Stale extends Error {
  override readonly name = 'Stale';
}

function brand(c: Omit<WeekConstraints, typeof constraintsBrand>): WeekConstraints {
  const out = { ...c };
  Object.defineProperty(out, 'toJSON', {
    enumerable: false,
    value: () => {
      throw new Error('week_constraints_not_serialisable');
    },
  });
  return Object.freeze(out) as WeekConstraints;
}

export function weekPlanningOps(db: Db, scope: Scope): WeekPlanning {
  async function members(): Promise<{ id: string; portionScale: unknown }[]> {
    const rows = await db
      .select({ id: person.id, role: person.role, portionScale: person.portionScale })
      .from(person)
      .where(eq(person.householdId, scope.householdId));
    return rows.sort((a, b) => (a.role === b.role ? 0 : a.role === 'owner' ? -1 : 1));
  }

  return Object.freeze({
    async constraints(start: IsoDate) {
      const rows = await members();
      const memberIds = rows.map((r) => r.id);
      const active = await db
        .select({ personId: planRulesVersion.personId, content: planRulesVersion.content })
        .from(planRulesVersion)
        .where(
          and(inArray(planRulesVersion.personId, memberIds), eq(planRulesVersion.status, 'active')),
        );
      const rulesOf = new Map<string, PlanRulesContent>();
      for (const r of active) {
        const v = validatePlanRules(r.content);
        if (!v.ok) throw new StoredWeekInvalid(v.errors.map((e) => `plan:${e.code}`));
        rulesOf.set(r.personId, r.content as PlanRulesContent);
      }
      const [week] = await db
        .select({ id: weekPlan.id })
        .from(weekPlan)
        .where(and(eq(weekPlan.householdId, scope.householdId), eq(weekPlan.start, start)));
      const stored = week
        ? await db
            .select({ personId: weekPlanPerson.personId, doc: weekPlanPerson.doc })
            .from(weekPlanPerson)
            .where(
              and(
                eq(weekPlanPerson.weekPlanId, week.id),
                inArray(weekPlanPerson.personId, memberIds),
              ),
            )
        : [];
      const personalByMember: Record<PersonId, PersonWeekDoc | null> = {};
      const prefs: Record<PersonId, PortionPref> = {};
      for (const r of rows) {
        personalByMember[r.id] = null;
        prefs[r.id] = toPortionPref(r.portionScale);
      }
      for (const s of stored) {
        const loaded = loadPersonWeekDoc(s.doc, s.personId, start);
        if (!loaded.ok) throw new StoredWeekInvalid((loaded.issues ?? []).map((i) => i.code));
        personalByMember[s.personId] = loaded.value;
      }
      return brand({
        memberIds,
        eaters: memberIds.map((id) => defaultEater(id, rulesOf.get(id) ?? null)),
        prefs,
        personalByMember,
      });
    },

    async saveGenerated(start, expectRev, household, persons) {
      const ids = new Set((await members()).map((r) => r.id));
      if (Object.keys(persons).some((id) => !ids.has(id)))
        throw new ScopeViolation('scope_key', 'week_plan_person');
      if (household.start !== start) throw new ScopeViolation('invalid_query', 'week_plan');
      try {
        return await db.transaction(async (tx) => {
          const at = and(eq(weekPlan.householdId, scope.householdId), eq(weekPlan.start, start));
          const rev = expectRev === null ? 1 : expectRev + 1;
          const [row] =
            expectRev === null
              ? await tx
                  .insert(weekPlan)
                  .values({ householdId: scope.householdId, start, doc: household, rev })
                  .returning({ id: weekPlan.id })
              : await tx
                  .update(weekPlan)
                  .set({ doc: household, rev })
                  .where(and(at, eq(weekPlan.rev, expectRev)))
                  .returning({ id: weekPlan.id });
          if (!row) throw new Stale();
          await tx.delete(weekPlanPerson).where(eq(weekPlanPerson.weekPlanId, row.id));
          const values = Object.entries(persons).map(([personId, doc]) => ({
            personId,
            weekPlanId: row.id,
            doc,
            rev: 1,
          }));
          if (values.length > 0) await tx.insert(weekPlanPerson).values(values);
          return { ok: true as const, rev };
        });
      } catch (e) {
        if (e instanceof Stale || isUniqueViolation(e)) return { ok: false, code: 'stale' };
        throw e;
      }
    },
  } satisfies WeekPlanning);
}
