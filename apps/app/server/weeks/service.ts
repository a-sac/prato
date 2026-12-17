/**
 * Week service (spec 033b, ADR-067): reads, generates and approves the stored week proposal. Data
 * access only through the caller's `ScopedDb`: the household doc via `sdb.shared`, the caller's own
 * person doc via `sdb.own`, and every member's constraints and the generated write via the trusted
 * `sdb.weekPlanning`. Stored docs are untrusted until `load*` accepts them; every generated week
 * passes the full `checkAll` gate before any write. The response is the caller's projection only.
 */
import { createHmac } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  adoptBankRefs,
  addDays,
  applySwap,
  bankCandidates,
  bankIdOf,
  bankRef,
  bankRefRecipes,
  bankRefsOf,
  carryDrift,
  carryFrom,
  carryGuests,
  checkAll,
  contextDrift,
  forCheck,
  generateCarried,
  generateWeek,
  guestCell,
  type GuestsInput,
  type HouseholdContext,
  type HouseholdServing,
  householdServingsFor,
  type IsoDate,
  isIsoDate,
  isWeekValid,
  loadPersonWeekDoc,
  loadWeekDoc,
  maxNewOf,
  type PersonId,
  type PlanFit,
  planFitsOf,
  type PlannerInput,
  type PlannerRecipe,
  type PlanRulesContent,
  type RecipeContent,
  recentFrom,
  recipePool,
  resolveWeek,
  type SampleRecipe,
  type SampleWeek,
  sampleDays,
  sampleView,
  setApproval,
  setGuests,
  splitDraft,
  dropPastPersonal,
  swapOptions,
  validatePlanRules,
  weekStart,
  type WeekDoc,
  weekViewFor,
  withLeftoverSnapshot,
  withoutPastDays,
  withRhythmSnapshot,
} from '@prato/domain';
import { readHouseholdContext } from '../context/store.ts';
import type { Member, ScopedDb } from '../db/scoped.ts';
import { isUniqueViolation } from '../db/errors.ts';
import { StoredWeekInvalid, type SwapWrite } from '../db/weeks.ts';
import type { FoodReference } from '../foods/catalog.ts';
import { ownAvoidPrefs } from '../prefs/store.ts';
import { insertRecipeTx, type PreparedRecipe, type RecipeTxDb } from '../recipes/store.ts';

export { StoredWeekInvalid };

export const WEEK_ERRORS = [
  'WEEK_OUT_OF_RANGE',
  'WEEK_NOT_FOUND',
  'MEAL_NOT_FOUND',
  'WEEK_STALE',
  'NO_RECIPES',
  'NOT_AN_OPTION',
  'OTHERS_CELL',
] as const;
export type WeekError = (typeof WEEK_ERRORS)[number];

export interface WeekDeps {
  /** The household's calendar date now (Europe/Lisbon). */
  today: () => IsoDate;
  /** Seed source for generation (stored with the week). */
  newSeed: () => number;
  reference: () => FoodReference;
  /**
   * The recipe bank prepared as a household copy would store it (027e, ADR-109): bank id ->
   * `PreparedRecipe`. Public content only; an empty map turns bank ideas off.
   */
  bank: () => ReadonlyMap<string, PreparedRecipe>;
}

/** A swap whose accepted recipe cannot be served or stored: a server bug, 500. */
export class WeekSwapInvalid extends Error {
  override readonly name = 'WeekSwapInvalid';
  constructor() {
    super('week_swap_invalid');
  }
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
  /**
   * 032e: the week before changed the leftovers it planned for this week after this week was
   * generated (`carryDrift`); generating this week again takes them over.
   */
  carryDrift: boolean;
  relaxed: boolean;
  /** `bankId` only for a bank ref (027e AC7): a dish from "Ideias de receitas" not yet adopted. */
  recipes: Record<string, { name: string; totalMinutes: number; bankId?: string; freezes?: true }>;
  /** The fridge days and freezer use the week was generated with (032c); labels judge age by it. */
  leftoverRhythm?: { fridgeDays: number; useFreezer: boolean };
  meals: unknown[];
  /** 032e: origins (key, date, meal) of the carried leftovers this viewer sees; absent if none. */
  carried?: { key: string; date: IsoDate; meal: string }[];
  /** Household data: every entry for every member (036 AC7). */
  guests: unknown[];
  mine: {
    meals: unknown[];
    servings: readonly HouseholdServing[];
    /** The viewer's own plan fit per meal key (033d badges); empty without a plan. */
    fits: Record<string, PlanFit>;
  };
}

export type WeekOutcome =
  | {
      readonly ok: true;
      readonly week: WeekBody | null;
      /** Swap only (033d): whether "Desfazer" (a re-swap to the previous recipe) will be accepted. */
      readonly undo?: boolean;
      /** Approve only (027e AC9): bank refs that became household recipes; absent when none. */
      readonly adopted?: number;
    }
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
  return row ? storedOf(row, start, memberIds) : null;
}

function storedOf(
  row: { id: string; rev: number; doc: unknown },
  start: IsoDate,
  memberIds: readonly PersonId[],
): StoredWeek {
  const loaded = loadWeekDoc(row.doc, memberIds);
  if (!loaded.ok) throw new StoredWeekInvalid((loaded.issues ?? []).map((i) => i.code));
  if (loaded.value.start !== start) throw new StoredWeekInvalid(['badDate']);
  return { id: row.id, rev: row.rev, doc: loaded.value };
}

/**
 * The stored week and (032e) the week before, in one query: the week before is `null` when absent
 * or unreadable (it only feeds `carryDrift`); the week itself throws as `readStored` does.
 */
async function readWithPrev(sdb: ScopedDb, start: IsoDate, memberIds: readonly PersonId[]) {
  const before = addDays(start, -7);
  const rows = await sdb.shared.select('week_plan', {
    where: (t, o) => o.inArray(t.start, [start, before]),
  });
  const row = rows.find((r) => r.start === start);
  const prevRow = rows.find((r) => r.start === before);
  let prev: WeekDoc | null = null;
  if (prevRow) {
    const loaded = loadWeekDoc(prevRow.doc, memberIds);
    prev = loaded.ok && loaded.value.start === before ? loaded.value : null;
  }
  return { stored: row ? storedOf(row, start, memberIds) : null, prev };
}

/** The caller's own active plan rules, or `null` (none, or one that no longer validates). */
async function ownRules(sdb: ScopedDb): Promise<PlanRulesContent | null> {
  const [row] = await sdb.own.select('plan_rules_version', {
    where: (c, o) => o.eq(c.status, 'active'),
    limit: 1,
  });
  return row && validatePlanRules(row.content).ok ? (row.content as PlanRulesContent) : null;
}

async function viewOf(
  sdb: ScopedDb,
  stored: StoredWeek,
  members: readonly Member[],
  today: IsoDate,
  deps: WeekDeps,
  /** The week before (032e `carryDrift`), when the caller already read it. */
  known?: { readonly prev: WeekDoc | null },
): Promise<WeekBody> {
  const self = sdb.scope.personId;
  const { start } = stored.doc;
  const memberIds = members.map((m) => m.id);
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
    memberIds,
    start,
  });
  // Names only for the recipes this viewer may see (a hidden cell's recipe is never looked up).
  const visible = [
    ...new Set(
      [...view.meals.map((m) => m.recipeId), ...view.mine.meals.map((m) => m.recipeId)].filter(
        (id): id is string => typeof id === 'string',
      ),
    ),
  ];
  const ids = visible.filter((id) => bankIdOf(id) === null);
  const refs = await resolveRefs(
    sdb,
    visible.filter((id) => bankIdOf(id) !== null),
    deps,
  );
  const rows =
    ids.length === 0
      ? []
      : await sdb.shared.select('recipe', { where: (t, o) => o.inArray(t.id, ids) });
  const recipes: WeekBody['recipes'] = {};
  for (const r of [...rows].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    const n = nameOf(r.content);
    if (n) recipes[r.id] = { ...n, ...(hasFreezes(r.content) ? { freezes: true as const } : {}) };
  }
  for (const [ref, n] of refs.names) recipes[ref] = n;
  // Own badges (033d): computed from the viewer's own docs and plan only, and only when they hold
  // diet data (a no-plan viewer costs no extra read).
  let fits: Record<string, PlanFit> = {};
  if (own && (own.servings.length > 0 || own.meals.some((m) => m.fit !== null))) {
    const { catalog, foods } = deps.reference();
    const pool = poolOf(rows, new Set(), deps);
    fits = planFitsOf(
      self,
      stored.doc,
      own,
      await ownRules(sdb),
      [...pool.recipes, ...refs.recipes],
      Object.fromEntries(catalog.map((c) => [c.id, c.category])),
      Object.fromEntries([...foods].map(([id, f]) => [id, f.contains])),
      // 028b: only the viewer's own prefs, read through `sdb.own` (never another member's).
      await ownAvoidPrefs(sdb),
    );
  }
  return {
    start,
    rev: stored.rev,
    status: view.status,
    members: view.members.map((m) => ({ ...m })),
    listReady: view.listReady,
    drift: contextDrift(stored.doc, current.days, today, household.context.rhythm),
    // Per viewer: only cooks and carried leftovers this member eats (ADR-042).
    carryDrift: carryDrift(
      known ? known.prev : ((await storedOrNull(sdb, addDays(start, -7), memberIds))?.doc ?? null),
      stored.doc,
      self,
    ),
    relaxed: view.relaxed,
    recipes,
    ...(stored.doc.leftoverRhythm
      ? {
          leftoverRhythm: {
            fridgeDays: stored.doc.leftoverRhythm.fridgeDays,
            useFreezer: stored.doc.leftoverRhythm.useFreezer,
          },
        }
      : {}),
    meals: [...view.meals],
    ...(view.carried ? { carried: view.carried.map((r) => ({ ...r })) } : {}),
    guests: [...view.guests],
    mine: { meals: [...view.mine.meals], servings: view.mine.servings, fits },
  };
}

/** The stored week, or `null` when absent or unreadable (regenerate may replace either). */
async function storedOrNull(sdb: ScopedDb, start: IsoDate, memberIds: readonly PersonId[]) {
  try {
    return await readStored(sdb, start, memberIds);
  } catch (e) {
    if (e instanceof StoredWeekInvalid) return null;
    throw e;
  }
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
  const { stored, prev } = await readWithPrev(
    sdb,
    start,
    members.map((m) => m.id),
  );
  return {
    ok: true,
    week: stored ? await viewOf(sdb, stored, members, today, deps, { prev }) : null,
  } satisfies WeekOutcome;
}

/** Shared dishes of stored weeks in the 7 days before `start` (AC3); an invalid old week is skipped. */
async function recentOf(
  sdb: ScopedDb,
  start: IsoDate,
  memberIds: readonly PersonId[],
  alias: Readonly<Record<string, string>>,
) {
  const rows = await sdb.shared.select('week_plan', {
    where: (t, o) => o.and(o.gte(t.start, addDays(start, -7)), o.lt(t.start, start)),
  });
  const docs = rows.flatMap((r) => {
    const loaded = loadWeekDoc(r.doc, memberIds);
    return loaded.ok ? [loaded.value] : [];
  });
  return recentFrom(docs, start, alias);
}

/** Household servings of every filled cell (031), sized by the domain's `householdServingsFor`. */
function servingsFor(
  input: PlannerInput,
  draft: Extract<ReturnType<typeof generateWeek>, { ok: true }>['value'],
  prefs: Readonly<Record<PersonId, { readonly scale: number }>>,
): HouseholdServing[] {
  const byId = new Map(input.recipes.map((r) => [r.id, r]));
  // 032e: the meals ahead are sized too (the cook's week buys them and cooks that much more).
  return [...draft.meals, ...(draft.ahead ?? [])].flatMap((m) => {
    if (m.recipeId === null) return [];
    const r = householdServingsFor(
      m,
      byId.get(m.recipeId) ?? null,
      (id) => draft.personal[id]?.servings.find((s) => s.key === m.key),
      prefs,
      input,
    );
    if (!r.ok) throw new WeekGenerateInvalid();
    return r.value;
  });
}

/**
 * Fresh bank copies per week never pass 2, whatever the novelty level (ADR-109 amendment, 028d
 * follow-up): `adventurous` may allow a 3rd new dish, never a 3rd fresh bank copy.
 */
const BANK_FRESH_CAP = 2;
const bankRoom = (maxNew: number) => Math.min(maxNew, BANK_FRESH_CAP);

/**
 * The cap of 2 new ideas is per week (ADR-109 amendment, 027e re-review): a bank copy adopted for
 * this week still counts as new. A copy does not record its week, so "fresh" is an unarchived
 * household row with a `bank_id` created on or after 7 days before `today` (the injected clock).
 */
const freshSince = (today: IsoDate) => new Date(`${addDays(today, -7)}T00:00:00Z`);

function freshCopyIds(
  rows: readonly { id: string; bankId: string | null; archivedAt: Date | null; createdAt: Date }[],
  today: IsoDate,
): ReadonlySet<string> {
  const since = freshSince(today).getTime();
  return new Set(
    rows.flatMap((r) =>
      r.bankId !== null && r.archivedAt === null && r.createdAt.getTime() >= since ? [r.id] : [],
    ),
  );
}

/**
 * The planner's recipe pool from household recipe rows only: `known`, except fresh bank copies
 * (`fresh`), which share the strict cap and stay on shared cells (027e re-review).
 */
function poolOf(
  rows: readonly { id: string; content: unknown; bankId: string | null }[],
  fresh: ReadonlySet<string>,
  deps: WeekDeps,
) {
  const pool = recipePool(
    { household: rows.map((r) => ({ id: r.id, content: r.content, bankId: r.bankId })), bank: [] },
    deps.reference().foods,
  );
  return {
    ...pool,
    recipes: pool.recipes.map((r) => (fresh.has(r.id) ? { ...r, known: false } : r)),
  };
}

/** `{ name, totalMinutes }` of stored content, or `null` when it lacks them. */
function nameOf(content: unknown): { name: string; totalMinutes: number } | null {
  const c = content as Partial<RecipeContent> | null;
  return typeof c?.name === 'string' && typeof c.totalMinutes === 'number'
    ? { name: c.name, totalMinutes: c.totalMinutes }
    : null;
}

/** Whether a stored recipe carries the `freezes` tag (032d: "Do congelador" needs it). */
function hasFreezes(content: unknown): boolean {
  const tags = (content as Partial<RecipeContent> | null)?.tags;
  return Array.isArray(tags) && (tags as readonly string[]).includes('freezes');
}

/** The household's unarchived copies of bank entries: bank id -> row (027e). */
async function copiesOf(sdb: Pick<ScopedDb, 'shared'>, bankIds: readonly string[]) {
  const rows =
    bankIds.length === 0
      ? []
      : await sdb.shared.select('recipe', {
          where: (t, o) => o.and(o.inArray(t.bankId, [...bankIds]), o.isNull(t.archivedAt)),
        });
  return new Map(rows.flatMap((r) => (r.bankId === null ? [] : [[r.bankId, r] as const])));
}

const bankContent = (deps: WeekDeps): ReadonlyMap<string, RecipeContent> =>
  new Map([...deps.bank()].map(([id, p]) => [id, p.content]));

/**
 * Stored bank refs resolved (027e AC7): the household's unarchived copy with that `bank_id` when
 * one exists, else the prepared bank entry. Planner recipes keep the ref as id (`known: false`) so
 * a stored ref is never `unknownRecipe`; names carry `bankId`. Public content and household rows only.
 */
async function resolveRefs(sdb: Pick<ScopedDb, 'shared'>, refs: readonly string[], deps: WeekDeps) {
  const ids = refs.flatMap((r) => {
    const id = bankIdOf(r);
    return id === null ? [] : [id];
  });
  const copies = await copiesOf(sdb, ids);
  const bank = deps.bank();
  const recipes = bankRefRecipes(
    refs,
    bankContent(deps),
    new Map([...copies].map(([id, r]) => [id, r.content])),
    deps.reference().foods,
  );
  const names = new Map<
    string,
    { name: string; totalMinutes: number; bankId: string; freezes?: true }
  >();
  for (const ref of [...refs].sort()) {
    const id = bankIdOf(ref);
    if (id === null) continue;
    const content = copies.get(id)?.content ?? bank.get(id)?.content;
    const n = nameOf(content);
    if (n)
      names.set(ref, {
        ...n,
        bankId: id,
        ...(hasFreezes(content) ? { freezes: true as const } : {}),
      });
  }
  return { recipes, names };
}

/** What the planner may draw from the bank: fresh candidates (generate) or a stored week's refs. */
type BankPool = 'candidates' | readonly string[];

/** `known: false` planner recipes from the bank (027e AC6/AC7). `all` = every household row. */
async function bankRecipesOf(
  sdb: ScopedDb,
  all: readonly {
    id: string;
    content: unknown;
    nameKey: string;
    bankId: string | null;
    archivedAt: Date | null;
  }[],
  bank: BankPool,
  fresh: number,
  maxNew: number,
  deps: WeekDeps,
): Promise<readonly PlannerRecipe[]> {
  if (bank !== 'candidates') return (await resolveRefs(sdb, bank, deps)).recipes;
  // The week's cap is spent by copies already adopted for it (027e re-review).
  if (fresh >= bankRoom(maxNew)) return [];
  const entries = [...deps.bank()].map(([id, p]) => ({ id, content: p.content }));
  if (entries.length === 0) return [];
  const candidates = bankCandidates(
    entries,
    all.map((r) => ({ bankId: r.bankId, nameKey: r.nameKey, archived: r.archivedAt !== null })),
  );
  return recipePool({ household: [], bank: candidates }, deps.reference().foods).recipes;
}

/**
 * The one `PlannerInput` both generation and the swap gate judge (033b/033d): household recipes
 * (unarchived only unless `includeArchived`), bank recipes (027e: `candidates` for generation, the
 * stored week's refs for the gate), the global catalog and allergen map, every member's
 * constraints, the household context and the week's recent dishes. `days` picks the days from the
 * household context; `seed` is the generation seed.
 */
async function plannerInputOf(
  sdb: ScopedDb,
  start: IsoDate,
  days: (household: HouseholdContext) => PlannerInput['days'],
  seed: number,
  deps: WeekDeps,
  opts: { includeArchived: boolean; memberIds: readonly PersonId[]; bank: BankPool },
) {
  const today = deps.today();
  const { catalog, foods } = deps.reference();
  const all = await sdb.shared.select('recipe', {});
  const rows = opts.includeArchived ? all : all.filter((r) => r.archivedAt === null);
  const fresh = freshCopyIds(all, today);
  const pool = poolOf(rows, fresh, deps);
  const household = (await readHouseholdContext(sdb, today)).context;
  const maxNew = maxNewOf(household.novelty);
  const fromBank = await bankRecipesOf(sdb, all, opts.bank, fresh.size, maxNew, deps);
  // A ref of a past week names the household copy when one exists (027e AC12).
  const alias = Object.fromEntries(
    all.flatMap((r) =>
      r.bankId !== null && r.archivedAt === null ? [[bankRef(r.bankId), r.id] as const] : [],
    ),
  );
  const constraints = await sdb.weekPlanning.constraints();
  const input: PlannerInput = {
    start,
    days: days(household),
    household: { equipment: household.equipment, rhythm: household.rhythm },
    eaters: constraints.eaters,
    recipes: [...pool.recipes, ...fromBank],
    // The global 021 catalog and 026 allergen map, never a plan (031 contract).
    categoryOfFood: Object.fromEntries(catalog.map((c) => [c.id, c.category])),
    containsOfFood: Object.fromEntries([...foods].map(([id, f]) => [id, f.contains])),
    seed,
    // 027e: `maxNew` is a hard cap and new dishes only go to shared cells (ADR-109); the household
    // novelty level sets it (028d, absent = 2).
    novelty: { maxNew, strict: true },
    recent: await recentOf(sdb, start, opts.memberIds, alias),
    // The household's mean taste (028e) ranks cooks for shared cells only; a cook eaten by one member
    // alone (personal, individual, lunchbox) uses that member's own `Eater.affinity` (ADR-110).
    affinity: constraints.affinity,
    fixed: [],
  };
  return { input, rows, prefs: constraints.prefs, leftovers: constraints.leftovers };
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

  const drafted = await draftWeek(sdb, start, deps.newSeed(), memberIds, today, deps, {
    acrossWeeks: true,
  });
  if (!drafted) return fail('NO_RECIPES');
  const { input, split, persons } = drafted;
  // Guests of a readable stored week stay on meals that still have a home cell (036 AC9).
  const carried = carryGuests(
    (await storedOrNull(sdb, start, memberIds))?.doc.guests,
    split.meals,
    today,
  );
  const doc = carried.length > 0 ? { ...split, guests: carried } : split;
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

/**
 * 032e: the week before's carried leftovers the planner can still resolve. A cook whose recipe is
 * no longer offered (archived since) or whose eaters are no longer all members is dropped with its
 * leftovers, which are then cooked fresh, so the week before never blocks this one.
 */
function offeredCarry(
  carry: ReturnType<typeof carryFrom>,
  recipeIds: ReadonlySet<string>,
  memberIds: readonly PersonId[],
): ReturnType<typeof carryFrom> {
  const carryIn = carry.carryIn.filter(
    (c) => recipeIds.has(c.recipeId) && c.eaters.every((id) => memberIds.includes(id)),
  );
  const roots = new Set(carryIn.map((c) => c.key));
  const fixed = carry.fixed.filter(
    (f) => recipeIds.has(f.recipeId) && f.leftoverOf !== undefined && roots.has(f.leftoverOf),
  );
  return { carryIn, fixed };
}

/**
 * Generate's pipeline up to the split documents, writing nothing (shared by `generate` and the
 * 028g sample): the planner input, the draft from today on with no-plan portions, servings and
 * the split. It runs no `checkAll`: each caller gates the result itself before using it. `null`
 * when no household recipe exists (`NO_RECIPES`). The sample passes `cellsOf` (its shared cells)
 * and `stableDraws` (ADR-110); generate passes neither.
 */
async function draftWeek(
  sdb: ScopedDb,
  start: IsoDate,
  seed: number,
  memberIds: readonly PersonId[],
  today: IsoDate,
  deps: WeekDeps,
  {
    cellsOf = (days) => days,
    stableDraws = false,
    acrossWeeks = false,
  }: {
    cellsOf?: (days: PlannerInput['days']) => PlannerInput['days'];
    stableDraws?: boolean;
    /** 032e (generate only): plan leftovers onto next week and take over the week before's. */
    acrossWeeks?: boolean;
  } = {},
) {
  const planned = await plannerInputOf(
    sdb,
    start,
    (household) =>
      cellsOf(withoutPastDays(resolveWeek({ household, memberIds, start }).days, today)),
    seed,
    deps,
    { includeArchived: false, memberIds, bank: 'candidates' },
  );
  const { prefs, leftovers } = planned;
  // 032e: next week's days (resolved from the routine, never `own`) may take leftovers of this
  // week's cooks; the week before's meals ahead that are still cells here become fixed leftovers
  // resolved through `carryIn` (an unreadable week before carries nothing).
  // The stored `carryIn` snapshots every cook of the week before (drift compares with it); the
  // planner gets only those it can resolve (`offeredCarry`).
  const carried = acrossWeeks
    ? carryFrom(
        (await storedOrNull(sdb, addDays(start, -7), memberIds))?.doc ?? null,
        planned.input.days,
      )
    : null;
  const across = carried
    ? {
        ahead: {
          days: resolveWeek({
            household: (await readHouseholdContext(sdb, today)).context,
            memberIds,
            start: addDays(start, 7),
          }).days,
        },
        ...offeredCarry(carried, new Set(planned.input.recipes.map((r) => r.id)), memberIds),
      }
    : null;
  // 032c: leftovers go only to members who accept them now; each value is snapshotted in that
  // member's own person doc, which later edit gates read (a change in Eu applies to new weeks).
  const input: PlannerInput = {
    ...planned.input,
    ...(stableDraws ? { stableDraws: true } : {}),
    ...(across ? { ahead: across.ahead, fixed: across.fixed, carryIn: across.carryIn } : {}),
    eaters: planned.input.eaters.map((e) => ({
      ...e,
      acceptsLeftovers: leftovers[e.memberId] ?? true,
    })),
  };
  // The bank alone never makes a week (027e AC6).
  if (!input.recipes.some((r) => r.known)) return null;
  // A carried leftover this week can no longer take is dropped (cooked fresh instead).
  const generated = generateCarried(input, generateWeek);
  if (!generated.ok) throw new WeekGenerateInvalid();
  const noPlan = new Set(input.eaters.filter((e) => e.rules === null).map((e) => e.memberId));
  // From today on; a no-plan member's slot recipes at their usual portion (031b).
  const draft = {
    ...generated.value,
    personal: Object.fromEntries(
      Object.entries(generated.value.personal).map(([id, p]) => {
        const scale = prefs[id]?.scale;
        const meals = dropPastPersonal(p.meals, today).map((m) =>
          noPlan.has(id) && scale !== undefined && m.recipeId !== null ? { ...m, scale } : m,
        );
        return [id, { ...p, meals }];
      }),
    ),
  };
  const servings = servingsFor(input, draft, prefs);
  const { household: split, persons } = splitDraft(
    draft,
    input.days,
    servings,
    leftovers,
    input.household.rhythm,
    carried?.carryIn ?? [],
  );
  return { input, rows: planned.rows, draft, split, persons };
}

/** The sample's seed for a household and week (028g AC15, ADR-110). */
export type SampleSeed = (householdId: string, start: IsoDate) => number;

/**
 * HMAC-SHA256(`key`, `householdId:start`) as a uint32 (ADR-110 amendment): stable per household and
 * week, so the sample changes with answers and not by chance, yet nobody without the server secret
 * can replay the planner offline to test a guess about the other member's private prefs.
 */
export function keyedSampleSeed(key: string | Uint8Array): SampleSeed {
  return (householdId, start) =>
    createHmac('sha256', key).update(`${householdId}:${start}`).digest().readUInt32BE(0);
}

/**
 * `GET /api/weeks/sample` (028g AC15): a dry run of generate for next Monday that stores nothing,
 * planned on shared meals only and projected onto them as names (`sampleDays`, `sampleView`; a
 * one-person household's own cells), with the household's keyed seed (`seedOf`). `{ empty: true }`
 * where generate would answer `NO_RECIPES`. A member's stored doc that fails to load, or a draft
 * that fails `checkAll`, fails closed (500), as in generate.
 */
export async function sample(
  sdb: ScopedDb,
  deps: WeekDeps,
  seedOf: SampleSeed,
): Promise<SampleWeek | { readonly empty: true }> {
  const today = deps.today();
  const start = addDays(weekStart(today), 7);
  const members = await sdb.members();
  const memberIds = members.map((m) => m.id);
  // Shared meals only (all of a one-person household's): the other member's prefs that touch only
  // their own single-eater cells never reach the planner, so they cannot move the shared picks.
  // Draws independent of never-shown candidates (`stableDraws`): a private hard pref that removes
  // only dishes the sample never shows cannot move a shown pick.
  const seed = seedOf(sdb.scope.householdId, start);
  const drafted = await draftWeek(sdb, start, seed, memberIds, today, deps, {
    cellsOf: (days) => sampleDays(days, members.length),
    stableDraws: true,
  });
  if (!drafted) return { empty: true };
  const { input, rows, draft, split, persons } = drafted;
  if (!isWeekValid(checkAll(...forCheck(split, persons), input))) throw new WeekGenerateInvalid();
  // Names of the shown picks only (shared; a one-person household's own): household rows, else the
  // public bank entry (027e).
  const known = new Map(input.recipes.map((r) => [r.id, r.known]));
  const content = new Map(rows.map((r) => [r.id, r.content]));
  const bank = deps.bank();
  const names = new Map<string, SampleRecipe>();
  const solo = members.length <= 1;
  for (const m of draft.meals) {
    if ((!solo && m.kind !== 'shared') || m.recipeId === null || names.has(m.recipeId)) continue;
    const id = bankIdOf(m.recipeId);
    const n = nameOf(id === null ? content.get(m.recipeId) : bank.get(id)?.content);
    if (n) names.set(m.recipeId, { name: n.name, known: known.get(m.recipeId) ?? false });
  }
  return sampleView(draft, names, members.length);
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
  const week = await viewOf(sdb, { id: stored.id, rev: rev + 1, doc }, members, today, deps);
  const refs = approved ? bankRefsOf(doc) : [];
  if (refs.length === 0) {
    const written = await sdb.shared.update('week_plan', { doc, rev: rev + 1 }, (t, o) =>
      o.and(o.eq(t.id, stored.id), o.eq(t.rev, rev)),
    );
    if (written.length === 0) return fail('WEEK_STALE');
    return { ok: true, week };
  }

  // Only an approval that adopts reads the novelty level (028d).
  const maxNew = maxNewOf((await readHouseholdContext(sdb, today)).context.novelty);
  // 027e AC9/AC10: adopt the refs and store the approval in one transaction (CAS on `rev`). A
  // parallel copy of the same bank entry (`recipe_household_bank_key`) retries once, then is stale.
  const step = () =>
    sdb.transaction((tx) => adoptAndStore(tx, stored.id, rev, doc, refs, memberIds, maxNew, deps));
  let adopted: Adopted;
  try {
    try {
      adopted = await step();
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      adopted = await step();
    }
  } catch (err) {
    // A CAS miss threw inside the transaction, so its inserts are rolled back (AC10).
    if (err instanceof CasMiss || isUniqueViolation(err)) return fail('WEEK_STALE');
    throw err;
  }
  if (adopted.count === 0) return { ok: true, week };
  console.info(`week_bank_adopted:${String(adopted.count)}`);
  // The approval is stored: a view that fails to rebuild now answers the pre-built one (the client
  // refetches), never a 500 for a write that happened.
  let after = week;
  try {
    after = await viewOf(
      sdb,
      { id: stored.id, rev: rev + 1, doc: adopted.doc },
      members,
      today,
      deps,
    );
  } catch {
    console.error('week_adopted_view_failed');
  }
  return { ok: true, week: after, adopted: adopted.count };
}

interface Adopted {
  readonly doc: WeekDoc;
  readonly count: number;
}

/** Thrown inside the adoption transaction on a CAS miss, so its inserts roll back. */
class CasMiss extends Error {
  override readonly name = 'CasMiss';
  constructor() {
    super('week_cas_miss');
  }
}

/**
 * One adoption step on `tx` (household scope only: `recipe` and `week_plan`). Each distinct ref
 * reuses the unarchived copy with its `bank_id` or inserts one from the prepared bank entry; a ref
 * whose entry is gone, whose name key an unarchived recipe holds, that would pass `RECIPE_LIMIT`
 * or the week's cap of fresh copies (`maxNew`, the household's novelty level at approval, never
 * above `BANK_FRESH_CAP`; 027e re-review, 028d) stays a ref (027e AC11). Throws
 * `CasMiss` when `rev` moved on.
 */
async function adoptAndStore(
  tx: RecipeTxDb,
  id: string,
  rev: number,
  doc: WeekDoc,
  refs: readonly string[],
  memberIds: readonly PersonId[],
  maxNew: number,
  deps: WeekDeps,
): Promise<Adopted> {
  const bank = deps.bank();
  const map: Record<string, string> = {};
  const copies = await copiesOf(
    tx,
    refs.flatMap((r) => bankIdOf(r) ?? []),
  );
  // Per-week cap (027e re-review): fresh copies already adopted for this week leave fewer inserts.
  const fresh = await tx.shared.select('recipe', {
    where: (t, o) =>
      o.and(
        o.isNotNull(t.bankId),
        o.isNull(t.archivedAt),
        o.gte(t.createdAt, freshSince(deps.today())),
      ),
  });
  let room = bankRoom(maxNew) - fresh.length;
  for (const ref of refs) {
    const bankId = bankIdOf(ref);
    if (bankId === null) continue;
    const copy = copies.get(bankId);
    if (copy) {
      map[ref] = copy.id;
      continue;
    }
    const entry = bank.get(bankId);
    if (!entry) continue;
    const [clash] = await tx.shared.select('recipe', {
      where: (t, o) => o.and(o.eq(t.nameKey, entry.nameKey), o.isNull(t.archivedAt)),
      limit: 1,
    });
    if (clash || room <= 0) continue;
    const r = await insertRecipeTx(tx, entry, 'bank', bankId);
    if (r.ok) {
      map[ref] = r.value.id;
      room -= 1;
    } else if (r.error === 'alreadyAdded') map[ref] = r.id;
  }
  const next = adoptBankRefs(doc, map);
  // Never store a doc the next GET would reject.
  if (!loadWeekDoc(next, memberIds).ok) throw new WeekGenerateInvalid();
  const written = await tx.shared.update('week_plan', { doc: next, rev: rev + 1 }, (t, o) =>
    o.and(o.eq(t.id, id), o.eq(t.rev, rev)),
  );
  if (written.length === 0) throw new CasMiss();
  return { doc: next, count: Object.keys(map).length };
}

/** Whatever a swap reads (033d): the stored week, every member's person docs, the gate input. */
const refuse = (code: WeekError) => ({ ok: false as const, code });

async function swapContext(sdb: ScopedDb, start: string, deps: WeekDeps) {
  const today = deps.today();
  if (!inRange(start, today)) return refuse('WEEK_OUT_OF_RANGE');
  const members = await sdb.members();
  const memberIds = members.map((m) => m.id);
  const stored = await readStored(sdb, start, memberIds);
  if (!stored) return refuse('WEEK_NOT_FOUND');
  const persons = await sdb.weekPlanning.storedPersons(start);
  // The days and seed the week was planned from, so the gate judges the stored cells as generated.
  // Archived recipes stay known to the gate (other cells may still name them) but are not offered.
  const { input, rows, prefs } = await plannerInputOf(
    sdb,
    start,
    () => stored.doc.days,
    stored.doc.seed,
    deps,
    { includeArchived: true, memberIds, bank: bankRefsOf(stored.doc) },
  );
  const active = new Set(rows.filter((r) => r.archivedAt === null).map((r) => r.id));
  return {
    ok: true as const,
    today,
    members,
    memberIds,
    stored,
    persons,
    prefs,
    // 032c AC8: who accepts leftovers is the week's snapshot, never the current preference, so a
    // later change in Eu never blocks an edit of this week.
    // The same for the fridge days and freezer use: the week's snapshot judges leftover age.
    input: {
      ...input,
      household: withRhythmSnapshot(input.household, stored.doc),
      eaters: withLeftoverSnapshot(input.eaters, persons.docs),
      // 032e: carried leftovers resolve through the week's own snapshot of the week before.
      ...(stored.doc.carryIn ? { carryIn: stored.doc.carryIn } : {}),
    },
    offered: (id: string) => active.has(id),
    names: new Map(
      rows.flatMap((r) => {
        const c = r.content as Partial<RecipeContent>;
        return typeof c.name === 'string' && typeof c.totalMinutes === 'number'
          ? [[r.id, { name: c.name, totalMinutes: c.totalMinutes }] as const]
          : [];
      }),
    ),
  };
}

export interface SwapOption {
  id: string;
  name: string;
  totalMinutes: number;
}

export type OptionsOutcome =
  | { readonly ok: true; readonly options: SwapOption[] }
  | { readonly ok: false; readonly code: WeekError };

/** `GET /api/weeks/:start/meals/:key/options` (spec 033d AC9): the caller's swap options. */
export async function options(
  sdb: ScopedDb,
  start: string,
  key: string,
  deps: WeekDeps,
): Promise<OptionsOutcome> {
  const ctx = await swapContext(sdb, start, deps);
  if (!ctx.ok) return ctx;
  const ids = swapOptions(
    ctx.input,
    ctx.stored.doc,
    ctx.persons.docs,
    key,
    sdb.scope.personId,
    undefined,
    ctx.offered,
  );
  if (ids === null) return { ok: false, code: 'MEAL_NOT_FOUND' };
  return {
    ok: true,
    options: ids.flatMap((id) => {
      const n = ctx.names.get(id);
      return n ? [{ id, ...n }] : [];
    }),
  };
}

const SWAP_ERROR: Record<'notFound' | 'notAnOption' | 'othersCell', WeekError> = {
  notFound: 'MEAL_NOT_FOUND',
  notAnOption: 'NOT_AN_OPTION',
  othersCell: 'OTHERS_CELL',
};

/**
 * `PATCH /api/weeks/:start/meals/:key { recipeId, rev }` (spec 033d AC9): only a currently listed
 * option, else `NOT_AN_OPTION`, then re-gated; another member's single-eater cells and personal meals are
 * `MEAL_NOT_FOUND`, like an unknown key. An own personal meal writes only the caller's row.
 */
export async function swap(
  sdb: ScopedDb,
  start: string,
  key: string,
  recipeId: string,
  rev: number,
  deps: WeekDeps,
): Promise<WeekOutcome> {
  const ctx = await swapContext(sdb, start, deps);
  if (!ctx.ok) return ctx;
  if (ctx.stored.rev !== rev) return fail('WEEK_STALE');
  const self = sdb.scope.personId;
  const r = applySwap(
    ctx.input,
    ctx.stored.doc,
    ctx.persons.docs,
    ctx.memberIds,
    key,
    self,
    recipeId,
    ctx.prefs,
    ctx.offered,
  );
  if (!r.ok) {
    if (r.error === 'invalid') throw new WeekSwapInvalid();
    return fail(SWAP_ERROR[r.error]);
  }
  // Never store a doc the next GET would reject.
  if (
    !loadWeekDoc(r.household, ctx.memberIds).ok ||
    Object.entries(r.persons).some(([id, p]) => !loadPersonWeekDoc(p, id, ctx.stored.doc.start).ok)
  )
    throw new WeekSwapInvalid();
  const own = r.persons[self];
  if (r.kind === 'personal' && !own) throw new WeekSwapInvalid();
  const write: SwapWrite =
    r.kind === 'personal' && own
      ? { kind: 'own', person: own }
      : { kind: 'cell', household: r.household, persons: r.persons };
  const saved = await sdb.weekPlanning.saveCell(ctx.stored.doc.start, rev, write, ctx.persons.revs);
  if (!saved.ok) return fail('WEEK_STALE');
  const week = await viewOf(
    sdb,
    { id: ctx.stored.id, rev: saved.rev, doc: r.household },
    ctx.members,
    ctx.today,
    deps,
  );
  return { ok: true, week, undo: r.undo };
}

/**
 * `PUT /api/weeks/:start/meals/:key/guests { rev, guests }` (spec 036 AC8): sets or (with `null`)
 * removes the guests of the meal `key` is the home cell of. Household data: only the shared doc is
 * written (CAS on `rev`), never a person row. A key the caller may not give guests to is one
 * `MEAL_NOT_FOUND`. An unchanged value writes nothing.
 */
export async function setGuestsFor(
  sdb: ScopedDb,
  start: string,
  key: string,
  guests: GuestsInput | null,
  rev: number,
  deps: WeekDeps,
): Promise<WeekOutcome> {
  const today = deps.today();
  if (!inRange(start, today)) return fail('WEEK_OUT_OF_RANGE');
  const members = await sdb.members();
  const memberIds = members.map((m) => m.id);
  const stored = await readStored(sdb, start, memberIds);
  if (!stored) return fail('WEEK_NOT_FOUND');
  const cell = guestCell(stored.doc.meals, key, sdb.scope.personId);
  if (!cell) return fail('MEAL_NOT_FOUND');
  if (stored.rev !== rev) return fail('WEEK_STALE');
  const doc = setGuests(stored.doc, cell, guests);
  if (isDeepStrictEqual(doc.guests ?? [], stored.doc.guests ?? [])) {
    return { ok: true, week: await viewOf(sdb, stored, members, today, deps) };
  }
  if (!loadWeekDoc(doc, memberIds).ok) throw new WeekGenerateInvalid();
  const week = await viewOf(sdb, { id: stored.id, rev: rev + 1, doc }, members, today, deps);
  const written = await sdb.shared.update('week_plan', { doc, rev: rev + 1 }, (t, o) =>
    o.and(o.eq(t.id, stored.id), o.eq(t.rev, rev)),
  );
  if (written.length === 0) return fail('WEEK_STALE');
  return { ok: true, week };
}
