/**
 * Trusted planner capability (spec 033b/033d, ADR-067). The only module that reads every household
 * member's planning constraints (active plan rules, usual portion, food prefs: 028b, "Como sobras
 * reaquecidas": 032c) and stored
 * person week docs, and
 * writes every member's `week_plan_person` row of a generated week (or a swapped cell's servings). Routes reach it through
 * `sdb.weekPlanning`; it is never on `McpScopedDb` (until 035) and its read result is branded and
 * refuses JSON serialisation, so it cannot be returned to a client by accident.
 */
import { createHash } from 'node:crypto';
import {
  affinityOf,
  bankRef,
  defaultFoodPrefs,
  type Eater,
  eaterFromPrefs,
  loadFoodPrefs,
  loadPersonWeekDoc,
  loadWeekDoc,
  type IsoDate,
  type MealGuests,
  type PersonalMeal,
  type PlannedMeal,
  type HouseholdServing,
  type PersonId,
  type PersonWeekDoc,
  type PlanRulesContent,
  type PortionPref,
  toLeftoverPref,
  toPortionPref,
  validatePlanRules,
  type ValidFoodPrefs,
  type WeekDoc,
} from '@prato/domain';
import { and, eq, inArray, isNotNull, isNull } from 'drizzle-orm';
import { isUniqueViolation } from './errors.ts';
import { foodPrefs, person, planRulesVersion, recipe, weekPlan, weekPlanPerson } from './schema.ts';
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
  /**
   * The household's taste (028e AC12): `affinityOf` every member's ratings, with the bank alias.
   * Ranks cooks for shared cells only. With two members, given one's own rating the mean reveals the
   * other's, so it never ranks a cook eaten by one member alone (personal, `individual`, `lunchbox`):
   * those use that member's `Eater.affinity` (own ratings, ADR-110).
   */
  affinity: Readonly<Record<string, number>>;
  /**
   * Each member's "Como sobras reaquecidas" (032b/032c), own-row private data: the service sets
   * `Eater.acceptsLeftovers` from it at generation and snapshots each value in that member's own
   * person doc. `eaters` never carry it (edit gates read the snapshot instead).
   */
  leftovers: Readonly<Record<PersonId, boolean>>;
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

declare const groceryBrand: unique symbol;

/**
 * The demand inputs of one stored week (042c): the household cells, servings and guests, and every
 * member's personal meals flattened with no owner. `week` is `null` when no week is stored. `stamp`
 * is the week's source stamp (see `stamps`). **Server-only** (other members' personal meals);
 * `JSON.stringify` on it throws.
 */
export type GroceryInput = Readonly<{
  stamp: string;
  week: Readonly<{
    /** The week's cells, then (032e) its meals ahead: a cook's week buys what it covers. */
    meals: readonly PlannedMeal[];
    servings: readonly HouseholdServing[];
    personalMeals: readonly PersonalMeal[];
    guests: readonly MealGuests[];
    /** 032e: the week before's cooks of carried leftovers (already bought with that week). */
    carryIn: readonly { readonly key: string; readonly date: IsoDate }[];
  }> | null;
}> & { readonly [groceryBrand]: true };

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
   * is, after locking the week row at `expectRev`. The other member learns no meal content from it,
   * but the row's new `rev` changes the source stamp, so their list shows `weekChanged` (042c,
   * ADR-121 amendment): with two members that reveals that the caller changed something.
   */
  saveCell(
    start: IsoDate,
    expectRev: number,
    write: SwapWrite,
    revs: StoredPersons['revs'],
  ): Promise<SaveGeneratedResult>;
  /**
   * The week's grocery inputs (042c), read in one snapshot with its stamp. Person rows only of
   * current members. A household or person doc that fails to load throws `StoredWeekInvalid`.
   */
  groceryInput(start: IsoDate): Promise<GroceryInput>;
  /**
   * The source stamp of each week (042c AC4): a hash of the household `week_plan.rev` and the
   * sorted `rev`s of every member's `week_plan_person` row (no person id, so relabelling members
   * leaves it equal), or of "none" when no week is stored. Opaque: only a comparison leaves the
   * server.
   */
  stamps(starts: readonly IsoDate[]): Promise<ReadonlyMap<IsoDate, string>>;
}

/** The stamp of a week row and its person rows' revs (see `WeekPlanning.stamps`). */
export function sourceStamp(weekRev: number | null, personRevs: readonly number[]): string {
  const src =
    weekRev === null
      ? 'none'
      : `w${String(weekRev)}:${[...personRevs].sort((a, b) => a - b).join(',')}`;
  return createHash('sha256').update(src).digest('hex').slice(0, 32);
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
  async function members(
    tx: Db = db,
  ): Promise<{ id: string; portionScale: unknown; eatsLeftovers: unknown }[]> {
    const rows = await tx
      .select({
        id: person.id,
        role: person.role,
        portionScale: person.portionScale,
        eatsLeftovers: person.eatsLeftovers,
      })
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
      // 028b: each member's own food prefs. A doc that fails to load fails generation, sample and
      // swap closed (never "no allergies"); no row is the defaults.
      const stored = await db
        .select({ personId: foodPrefs.personId, doc: foodPrefs.doc })
        .from(foodPrefs)
        .where(inArray(foodPrefs.personId, memberIds));
      const foodPrefsOf = new Map<string, ValidFoodPrefs>();
      for (const r of stored) {
        // A present row with a nullish doc is invalid too (never read as the defaults).
        if (r.doc === null || r.doc === undefined) throw new StoredWeekInvalid(['prefs:nullDoc']);
        const loaded = loadFoodPrefs(r.doc);
        if (!loaded.ok)
          throw new StoredWeekInvalid((loaded.issues ?? []).map((i) => `prefs:${i.code}`));
        foodPrefsOf.set(r.personId, loaded.value);
      }
      // A `pass` on an idea and on the household copy with that `bank_id` block each other (027d).
      const copies = await db
        .select({ id: recipe.id, bankId: recipe.bankId })
        .from(recipe)
        .where(
          and(
            eq(recipe.householdId, scope.householdId),
            isNotNull(recipe.bankId),
            isNull(recipe.archivedAt),
          ),
        );
      const alias: Record<string, string> = {};
      for (const r of copies) if (r.bankId !== null) alias[bankRef(r.bankId)] = r.id;
      const prefs: Record<PersonId, PortionPref> = {};
      for (const r of rows) prefs[r.id] = toPortionPref(r.portionScale);
      const docs = memberIds.map((id) => foodPrefsOf.get(id) ?? defaultFoodPrefs());
      const leftovers: Record<PersonId, boolean> = {};
      for (const r of rows) leftovers[r.id] = toLeftoverPref(r.eatsLeftovers).eatsLeftovers;
      return brand({
        memberIds,
        eaters: memberIds.map((id, i) =>
          eaterFromPrefs(id, rulesOf.get(id) ?? null, docs[i] ?? defaultFoodPrefs(), alias),
        ),
        prefs,
        affinity: Object.freeze(
          affinityOf(
            docs.map((d) => d.taste),
            alias,
          ),
        ),
        leftovers,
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

    groceryInput(start) {
      return db.transaction(
        async (tx) => {
          const memberIds = (await members(tx)).map((r) => r.id);
          const [week] = await tx
            .select({ id: weekPlan.id, rev: weekPlan.rev, doc: weekPlan.doc })
            .from(weekPlan)
            .where(and(eq(weekPlan.householdId, scope.householdId), eq(weekPlan.start, start)))
            .limit(1);
          if (!week)
            return serverOnly(
              { stamp: sourceStamp(null, []), week: null },
              'grocery_input_not_serialisable',
            ) as GroceryInput;
          const loaded = loadWeekDoc(week.doc, memberIds);
          if (!loaded.ok) throw new StoredWeekInvalid((loaded.issues ?? []).map((i) => i.code));
          if (loaded.value.start !== start) throw new StoredWeekInvalid(['badDate']);
          const rows =
            memberIds.length === 0
              ? []
              : await tx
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
          const personalMeals: PersonalMeal[] = [];
          // Membership order (owner first), never the row order.
          for (const id of memberIds) {
            const r = rows.find((x) => x.personId === id);
            if (!r) continue;
            const p = loadPersonWeekDoc(r.doc, r.personId, start);
            if (!p.ok) throw new StoredWeekInvalid((p.issues ?? []).map((i) => i.code));
            personalMeals.push(...p.value.meals);
          }
          const doc = loaded.value;
          return serverOnly(
            {
              stamp: sourceStamp(
                week.rev,
                rows.map((r) => r.rev),
              ),
              week: serverOnly(
                {
                  meals: [...doc.meals, ...(doc.ahead ?? [])],
                  servings: doc.servings,
                  personalMeals,
                  guests: doc.guests ?? [],
                  carryIn: (doc.carryIn ?? []).map((c) => ({ key: c.key, date: c.date })),
                },
                'grocery_input_not_serialisable',
              ),
            },
            'grocery_input_not_serialisable',
          ) as unknown as GroceryInput;
        },
        { isolationLevel: 'repeatable read', accessMode: 'read only' },
      );
    },

    async stamps(starts) {
      const out = new Map<IsoDate, string>();
      if (starts.length === 0) return out;
      const weeks = await db
        .select({ id: weekPlan.id, start: weekPlan.start, rev: weekPlan.rev })
        .from(weekPlan)
        .where(
          and(eq(weekPlan.householdId, scope.householdId), inArray(weekPlan.start, [...starts])),
        );
      const persons =
        weeks.length === 0
          ? []
          : await db
              .select({ weekPlanId: weekPlanPerson.weekPlanId, rev: weekPlanPerson.rev })
              .from(weekPlanPerson)
              .innerJoin(person, eq(person.id, weekPlanPerson.personId))
              .where(
                and(
                  inArray(
                    weekPlanPerson.weekPlanId,
                    weeks.map((w) => w.id),
                  ),
                  eq(person.householdId, scope.householdId),
                ),
              );
      for (const start of starts) {
        const w = weeks.find((x) => x.start === start);
        out.set(
          start,
          w
            ? sourceStamp(
                w.rev,
                persons.filter((p) => p.weekPlanId === w.id).map((p) => p.rev),
              )
            : sourceStamp(null, []),
        );
      }
      return out;
    },
  } satisfies WeekPlanning);
}
