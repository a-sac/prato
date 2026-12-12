/**
 * Trusted planner capability (spec 033b/033d, ADR-067). The only module that reads every household
 * member's planning constraints (active plan rules, usual portion) and stored person week docs, and
 * writes every member's `week_plan_person` row of a generated week (or a swapped cell's servings). Routes reach it through
 * `sdb.weekPlanning`; it is never on `McpScopedDb` (until 035) and its read result is branded and
 * refuses JSON serialisation, so it cannot be returned to a client by accident.
 */
import {
  defaultEater,
  type Eater,
  loadPersonWeekDoc,
  type IsoDate,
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
}> & { readonly [constraintsBrand]: true };

declare const personsBrand: unique symbol;

/**
 * Every member's stored person doc of one week, each accepted by `loadPersonWeekDoc`, and its row
 * `rev`. **Server-only** (other members' diet data); `JSON.stringify` on it throws.
 */
export type StoredPersons = Readonly<{
  docs: Readonly<Record<PersonId, PersonWeekDoc>>;
  revs: Readonly<Record<PersonId, number>>;
}> & { readonly [personsBrand]: true };

/** A swap's write (033d): a 030 cell (household doc + changed eaters' rows) or the caller's own row. */
export type SwapWrite =
  | {
      readonly kind: 'cell';
      readonly household: WeekDoc;
      readonly persons: Readonly<Record<PersonId, PersonWeekDoc>>;
    }
  | { readonly kind: 'own'; readonly person: PersonWeekDoc };

export type SaveGeneratedResult =
  { readonly ok: true; readonly rev: number } | { readonly ok: false; readonly code: 'stale' };

export interface WeekPlanning {
  /**
   * Planner inputs only. Never reads stored week docs: generation replaces them, so a stored doc
   * that fails to load must not block the explicit regenerate that recovers it.
   */
  constraints(): Promise<WeekConstraints>;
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
  /**
   * The stored person docs of the household's week at `start` (swap gate input, 033d). A doc that
   * fails to load throws `StoredWeekInvalid` (codes only).
   */
  storedPersons(start: IsoDate): Promise<StoredPersons>;
  /**
   * Stores a swap in one transaction, CAS on the week's `rev` and on each written person row's
   * `rev` (from `storedPersons`). A cell write replaces the household doc (rev + 1) and the listed
   * members' rows; an `own` write replaces only the caller's row and leaves the week's `rev` as it
   * is (the other member learns nothing from it), after locking the week row at `expectRev`.
   */
  saveCell(
    start: IsoDate,
    expectRev: number,
    write: SwapWrite,
    revs: StoredPersons['revs'],
  ): Promise<SaveGeneratedResult>;
}

/** A stored plan or week doc that fails its loader. Codes only, never values or paths. */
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

function serverOnly<T extends object>(c: T, code: string): T {
  const out = { ...c };
  Object.defineProperty(out, 'toJSON', {
    enumerable: false,
    value: () => {
      throw new Error(code);
    },
  });
  return Object.freeze(out);
}

const brand = (c: Omit<WeekConstraints, typeof constraintsBrand>): WeekConstraints =>
  serverOnly(c, 'week_constraints_not_serialisable') as WeekConstraints;

export function weekPlanningOps(db: Db, scope: Scope): WeekPlanning {
  async function members(): Promise<{ id: string; portionScale: unknown }[]> {
    const rows = await db
      .select({ id: person.id, role: person.role, portionScale: person.portionScale })
      .from(person)
      .where(eq(person.householdId, scope.householdId));
    return rows.sort((a, b) => (a.role === b.role ? 0 : a.role === 'owner' ? -1 : 1));
  }

  return Object.freeze({
    async constraints() {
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
      const prefs: Record<PersonId, PortionPref> = {};
      for (const r of rows) prefs[r.id] = toPortionPref(r.portionScale);
      return brand({
        memberIds,
        eaters: memberIds.map((id) => defaultEater(id, rulesOf.get(id) ?? null)),
        prefs,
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

    async storedPersons(start) {
      const memberIds = (await members()).map((r) => r.id);
      const [week] = await db
        .select({ id: weekPlan.id })
        .from(weekPlan)
        .where(and(eq(weekPlan.householdId, scope.householdId), eq(weekPlan.start, start)))
        .limit(1);
      const docs: Record<PersonId, PersonWeekDoc> = {};
      const revs: Record<PersonId, number> = {};
      if (week && memberIds.length > 0) {
        const rows = await db
          .select({
            personId: weekPlanPerson.personId,
            doc: weekPlanPerson.doc,
            rev: weekPlanPerson.rev,
          })
          .from(weekPlanPerson)
          .where(
            and(
              eq(weekPlanPerson.weekPlanId, week.id),
              inArray(weekPlanPerson.personId, memberIds),
            ),
          );
        for (const r of rows) {
          const loaded = loadPersonWeekDoc(r.doc, r.personId, start);
          if (!loaded.ok) throw new StoredWeekInvalid((loaded.issues ?? []).map((i) => i.code));
          docs[r.personId] = loaded.value;
          revs[r.personId] = r.rev;
        }
      }
      return serverOnly({ docs, revs }, 'week_persons_not_serialisable') as StoredPersons;
    },

    async saveCell(start, expectRev, write, revs) {
      const ids = new Set((await members()).map((r) => r.id));
      const targets = write.kind === 'own' ? { [scope.personId]: write.person } : write.persons;
      if (Object.keys(targets).some((id) => !ids.has(id)))
        throw new ScopeViolation('scope_key', 'week_plan_person');
      if (write.kind === 'cell' && write.household.start !== start)
        throw new ScopeViolation('invalid_query', 'week_plan');
      try {
        return await db.transaction(async (tx) => {
          const at = and(
            eq(weekPlan.householdId, scope.householdId),
            eq(weekPlan.start, start),
            eq(weekPlan.rev, expectRev),
          );
          const [row] =
            write.kind === 'cell'
              ? await tx
                  .update(weekPlan)
                  .set({ doc: write.household, rev: expectRev + 1 })
                  .where(at)
                  .returning({ id: weekPlan.id })
              : await tx.select({ id: weekPlan.id }).from(weekPlan).where(at).for('update');
          if (!row) throw new Stale();
          for (const [personId, doc] of Object.entries(targets)) {
            const rev = revs[personId];
            if (rev === undefined) throw new Stale();
            const [written] = await tx
              .update(weekPlanPerson)
              .set({ doc, rev: rev + 1 })
              .where(
                and(
                  eq(weekPlanPerson.weekPlanId, row.id),
                  eq(weekPlanPerson.personId, personId),
                  eq(weekPlanPerson.rev, rev),
                ),
              )
              .returning({ id: weekPlanPerson.id });
            if (!written) throw new Stale();
          }
          return { ok: true as const, rev: write.kind === 'cell' ? expectRev + 1 : expectRev };
        });
      } catch (e) {
        if (e instanceof Stale) return { ok: false, code: 'stale' };
        throw e;
      }
    },
  } satisfies WeekPlanning);
}
