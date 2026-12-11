/**
 * Week service (spec 033b, ADR-067): reads, generates and approves the stored week proposal. Data
 * access only through the caller's `ScopedDb`: the household doc via `sdb.shared`, the caller's own
 * person doc via `sdb.own`, and every member's constraints and the generated write via the trusted
 * `sdb.weekPlanning`. Stored docs are untrusted until `load*` accepts them; every generated week
 * passes the full `checkAll` gate before any write. The response is the caller's projection only.
 */
import {
  addDays,
  checkAll,
  componentAvoid,
  contextDrift,
  type EaterProfile,
  forCheck,
  generateWeek,
  type HouseholdServing,
  type IsoDate,
  isIsoDate,
  isWeekValid,
  loadPersonWeekDoc,
  loadWeekDoc,
  type PersonId,
  type PlannerInput,
  type RecipeContent,
  recentFrom,
  recipePool,
  resolveWeek,
  servingsForMeal,
  setApproval,
  splitDraft,
  dropPastPersonal,
  weekStart,
  type WeekDoc,
  weekViewFor,
  withoutPastDays,
} from '@prato/domain';
import { readHouseholdContext } from '../context/store.ts';
import type { Member, ScopedDb } from '../db/scoped.ts';
import { StoredWeekInvalid } from '../db/weeks.ts';
import type { FoodReference } from '../foods/catalog.ts';

export { StoredWeekInvalid };

/** `maxNew` until 028 configures novelty (spec 033 AC3). */
const MAX_NEW = 2;

export const WEEK_ERRORS = [
  'WEEK_OUT_OF_RANGE',
  'WEEK_NOT_FOUND',
  'WEEK_STALE',
  'NO_RECIPES',
] as const;
export type WeekError = (typeof WEEK_ERRORS)[number];

export interface WeekDeps {
  /** The household's calendar date now (Europe/Lisbon). */
  today: () => IsoDate;
  /** Seed source for generation (stored with the week). */
  newSeed: () => number;
  reference: () => FoodReference;
}

/** A generated week that fails `checkAll`, or a planner/servings refusal: a server bug, 500. */
export class WeekGenerateInvalid extends Error {
  override readonly name = 'WeekGenerateInvalid';
  constructor() {
    super('week_generate_invalid');
  }
}

export interface WeekBody {
  start: IsoDate;
  rev: number;
  status: string;
  members: { id: string; displayName: string; isSelf: boolean; approved: boolean }[];
  listReady: boolean;
  drift: boolean;
  relaxed: boolean;
  recipes: Record<string, { name: string; totalMinutes: number }>;
  meals: unknown[];
  mine: { meals: unknown[]; servings: readonly HouseholdServing[] };
}

export type WeekOutcome =
  | { readonly ok: true; readonly week: WeekBody | null }
  | { readonly ok: false; readonly code: WeekError };

const fail = (code: WeekError): WeekOutcome => ({ ok: false, code });

/** This or next Lisbon week (spec 033 AC1). */
export function inRange(start: string, today: IsoDate): start is IsoDate {
  const thisWeek = weekStart(today);
  return isIsoDate(start) && (start === thisWeek || start === addDays(thisWeek, 7));
}

interface StoredWeek {
  readonly id: string;
  readonly rev: number;
  readonly doc: WeekDoc;
}

async function readStored(
  sdb: ScopedDb,
  start: IsoDate,
  memberIds: readonly PersonId[],
): Promise<StoredWeek | null> {
  const [row] = await sdb.shared.select('week_plan', {
    where: (t, o) => o.eq(t.start, start),
    limit: 1,
  });
  if (!row) return null;
  const loaded = loadWeekDoc(row.doc, memberIds);
  if (!loaded.ok) throw new StoredWeekInvalid((loaded.issues ?? []).map((i) => i.code));
  if (loaded.value.start !== start) throw new StoredWeekInvalid(['badDate']);
  return { id: row.id, rev: row.rev, doc: loaded.value };
}

async function viewOf(
  sdb: ScopedDb,
  stored: StoredWeek,
  members: readonly Member[],
  today: IsoDate,
): Promise<WeekBody> {
  const self = sdb.scope.personId;
  const { start } = stored.doc;
  const [ownRow] = await sdb.own.select('week_plan_person', {
    where: (t, o) => o.eq(t.weekPlanId, stored.id),
    limit: 1,
  });
  let own = null;
  if (ownRow) {
    const loaded = loadPersonWeekDoc(ownRow.doc, self, start);
    if (!loaded.ok) throw new StoredWeekInvalid((loaded.issues ?? []).map((i) => i.code));
    own = loaded.value;
  }
  const view = weekViewFor(
    self,
    stored.doc,
    own,
    members.map((m) => ({ id: m.id, displayName: m.displayName, sharing: m.sharing })),
  );
  const household = await readHouseholdContext(sdb, today);
  const current = resolveWeek({
    household: household.context,
    memberIds: members.map((m) => m.id),
    start,
  });
  // Names only for the recipes this viewer may see (a hidden cell's recipe is never looked up).
  const ids = [
    ...new Set(
      [...view.meals.map((m) => m.recipeId), ...view.mine.meals.map((m) => m.recipeId)].filter(
        (id): id is string => typeof id === 'string',
      ),
    ),
  ];
  const rows =
    ids.length === 0
      ? []
      : await sdb.shared.select('recipe', { where: (t, o) => o.inArray(t.id, ids) });
  const recipes: WeekBody['recipes'] = {};
  for (const r of [...rows].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    const c = r.content as Partial<RecipeContent>;
    if (typeof c.name === 'string' && typeof c.totalMinutes === 'number')
      recipes[r.id] = { name: c.name, totalMinutes: c.totalMinutes };
  }
  return {
    start,
    rev: stored.rev,
    status: view.status,
    members: view.members.map((m) => ({ ...m })),
    listReady: view.listReady,
    drift: contextDrift(stored.doc, current.days, today),
    relaxed: view.relaxed,
    recipes,
    meals: [...view.meals],
    mine: { meals: [...view.mine.meals], servings: view.mine.servings },
  };
}

/** Whether the stored week and the caller's own person doc both load (no view is built). */
async function readableFor(sdb: ScopedDb, start: IsoDate, memberIds: readonly PersonId[]) {
  try {
    const stored = await readStored(sdb, start, memberIds);
    if (!stored) return true;
    const [ownRow] = await sdb.own.select('week_plan_person', {
      where: (t, o) => o.eq(t.weekPlanId, stored.id),
      limit: 1,
    });
    return !ownRow || loadPersonWeekDoc(ownRow.doc, sdb.scope.personId, start).ok;
  } catch (e) {
    if (e instanceof StoredWeekInvalid) return false;
    throw e;
  }
}

export async function readWeek(sdb: ScopedDb, start: string, deps: WeekDeps) {
  const today = deps.today();
  if (!inRange(start, today)) return fail('WEEK_OUT_OF_RANGE');
  const members = await sdb.members();
  const stored = await readStored(
    sdb,
    start,
    members.map((m) => m.id),
  );
  return {
    ok: true,
    week: stored ? await viewOf(sdb, stored, members, today) : null,
  } satisfies WeekOutcome;
}

/** Shared dishes of stored weeks in the 7 days before `start` (AC3); an invalid old week is skipped. */
async function recentOf(sdb: ScopedDb, start: IsoDate, memberIds: readonly PersonId[]) {
  const rows = await sdb.shared.select('week_plan', {
    where: (t, o) => o.and(o.gte(t.start, addDays(start, -7)), o.lt(t.start, start)),
  });
  const docs = rows.flatMap((r) => {
    const loaded = loadWeekDoc(r.doc, memberIds);
    return loaded.ok ? [loaded.value] : [];
  });
  return recentFrom(docs, start);
}

/** Household servings of every filled cell (031): plan profiles for eaters with rules. */
function servingsFor(
  input: PlannerInput,
  draft: Extract<ReturnType<typeof generateWeek>, { ok: true }>['value'],
  prefs: Readonly<Record<PersonId, { readonly scale: number }>>,
): HouseholdServing[] {
  const byId = new Map(input.recipes.map((r) => [r.id, r]));
  const eaters = new Map(input.eaters.map((e) => [e.memberId, e]));
  return draft.meals.flatMap((m) => {
    if (m.recipeId === null) return [];
    const profiles = m.eaters.map((memberId): EaterProfile => {
      const e = eaters.get(memberId);
      const serving = draft.personal[memberId]?.servings.find((s) => s.key === m.key);
      if (e?.rules && serving)
        return {
          kind: 'plan',
          memberId,
          rules: e.rules,
          dayType: 'rest',
          avoid: componentAvoid(e.rules, e, input.containsOfFood),
          serving,
        };
      return { kind: 'noPlan', memberId, pref: { scale: prefs[memberId]?.scale ?? 1 } };
    });
    const r = servingsForMeal(m, byId.get(m.recipeId) ?? null, profiles, input.categoryOfFood);
    if (!r.ok) throw new WeekGenerateInvalid();
    return r.value.map((s) => s.household);
  });
}

export async function generate(
  sdb: ScopedDb,
  start: string,
  rev: number | null,
  deps: WeekDeps,
): Promise<WeekOutcome> {
  const today = deps.today();
  if (!inRange(start, today)) return fail('WEEK_OUT_OF_RANGE');
  const members = await sdb.members();
  const memberIds = members.map((m) => m.id);
  const [current] = await sdb.shared.select('week_plan', {
    where: (t, o) => o.eq(t.start, start),
    limit: 1,
  });
  // A stored week this caller cannot read (GET is a 500, so no rev to send) is replaced by an
  // explicit regenerate with `rev: null`, still CAS on the stored rev (spec 033: "never overwritten
  // except by an explicit regenerate").
  let expected = rev;
  if (current && rev === null && !(await readableFor(sdb, start, memberIds)))
    expected = current.rev;
  if ((current?.rev ?? null) !== expected) return fail('WEEK_STALE');

  const { catalog, foods } = deps.reference();
  const rows = await sdb.shared.select('recipe', { where: (t, o) => o.isNull(t.archivedAt) });
  const pool = recipePool(
    { household: rows.map((r) => ({ id: r.id, content: r.content, bankId: r.bankId })), bank: [] },
    foods,
  );
  if (pool.recipes.length === 0) return fail('NO_RECIPES');

  const household = (await readHouseholdContext(sdb, today)).context;
  const days = withoutPastDays(resolveWeek({ household, memberIds, start }).days, today);
  const constraints = await sdb.weekPlanning.constraints();
  const input: PlannerInput = {
    start,
    days,
    household: { equipment: household.equipment, rhythm: household.rhythm },
    eaters: constraints.eaters,
    recipes: pool.recipes,
    // The global 021 catalog and 026 allergen map, never a plan (031 contract).
    categoryOfFood: Object.fromEntries(catalog.map((c) => [c.id, c.category])),
    containsOfFood: Object.fromEntries([...foods].map(([id, f]) => [id, f.contains])),
    seed: deps.newSeed(),
    novelty: { maxNew: MAX_NEW },
    recent: await recentOf(sdb, start, memberIds),
    affinity: {},
    fixed: [],
  };
  const generated = generateWeek(input);
  if (!generated.ok) throw new WeekGenerateInvalid();
  const noPlan = new Set(input.eaters.filter((e) => e.rules === null).map((e) => e.memberId));
  // From today on; a no-plan member's slot recipes at their usual portion (031b).
  const draft = {
    ...generated.value,
    personal: Object.fromEntries(
      Object.entries(generated.value.personal).map(([id, p]) => {
        const scale = constraints.prefs[id]?.scale;
        const meals = dropPastPersonal(p.meals, today).map((m) =>
          noPlan.has(id) && scale !== undefined && m.recipeId !== null ? { ...m, scale } : m,
        );
        return [id, { ...p, meals }];
      }),
    ),
  };
  const servings = servingsFor(input, draft, constraints.prefs);
  const { household: doc, persons } = splitDraft(draft, input.days, servings);
  if (!isWeekValid(checkAll(...forCheck(doc, persons), input))) throw new WeekGenerateInvalid();
  // Never store a doc the next GET would reject.
  if (
    !loadWeekDoc(doc, memberIds).ok ||
    Object.entries(persons).some(([id, p]) => !loadPersonWeekDoc(p, id, start).ok)
  )
    throw new WeekGenerateInvalid();

  const saved = await sdb.weekPlanning.saveGenerated(start, expected, doc, persons);
  if (!saved.ok) return fail('WEEK_STALE');
  return readWeek(sdb, start, deps);
}

export async function approve(
  sdb: ScopedDb,
  start: string,
  rev: number,
  approved: boolean,
  deps: WeekDeps,
): Promise<WeekOutcome> {
  const today = deps.today();
  if (!inRange(start, today)) return fail('WEEK_OUT_OF_RANGE');
  const members = await sdb.members();
  const memberIds = members.map((m) => m.id);
  const stored = await readStored(sdb, start, memberIds);
  if (!stored) return fail('WEEK_NOT_FOUND');
  if (stored.rev !== rev) return fail('WEEK_STALE');
  const doc = setApproval(stored.doc, memberIds, sdb.scope.personId, approved, today);
  // The view (incl. the caller's own person doc) is built before the write, so a doc that fails to
  // load is a 500 with nothing written, never a stored approval answered as a failure.
  const week = await viewOf(sdb, { id: stored.id, rev: rev + 1, doc }, members, today);
  const written = await sdb.shared.update('week_plan', { doc, rev: rev + 1 }, (t, o) =>
    o.and(o.eq(t.id, stored.id), o.eq(t.rev, rev)),
  );
  if (written.length === 0) return fail('WEEK_STALE');
  return { ok: true, week };
}
