import type { PersonId } from '../context/types';
import { isWeekValid } from '../planner/check';
import {
  eligible,
  hardHit,
  prepareEaters,
  smallOkHit,
  type PreparedEater,
} from '../planner/eligible';
import { cellServing, householdServingsFor, swapWhy } from '../planner/generate';
import { PERSONAL_LIMITS } from '../planner/bounds';
import { checkAll, PERSONAL_SLOT_TAG } from '../planner/personal';
import type {
  MealCell,
  PersonalMeal,
  PlannedMeal,
  PlannerInput,
  PlannerRecipe,
  Serving,
  Violation,
  WeekCheck,
} from '../planner/types';
import { DEFAULT_PORTION_PREF } from '../servings/bounds';
import type { HouseholdServing, PortionPref } from '../servings/types';
import { afterEdit } from './approval';
import { forCheck } from './split';
import type { EditKind, PersonWeekDoc, WeekDoc } from './types';

/** At most this many options, from at most this many `checkAll` runs (spec 033d). */
export const SWAP_LIMITS = { options: 8, checks: 24 } as const;

export type SwapTarget =
  | { readonly kind: 'cell'; readonly meal: PlannedMeal }
  | { readonly kind: 'personal'; readonly meal: PersonalMeal };

type Persons = Readonly<Record<PersonId, PersonWeekDoc>>;

const own = (persons: Persons, id: PersonId): PersonWeekDoc | undefined =>
  Object.prototype.hasOwnProperty.call(persons, id) ? persons[id] : undefined;

/**
 * What `viewer` may swap under `key` (ADR-042 edit rule): a shared cell, one of their own
 * individual or lunch-box cells, or one of their own personal meals. Anything else, including
 * another member's single-eater cell or personal meal, is `null`, exactly like an unknown key.
 */
export function swapTarget(
  doc: Pick<WeekDoc, 'meals'>,
  persons: Persons,
  key: string,
  viewer: PersonId,
): SwapTarget | null {
  const cell = doc.meals.find((m) => m.key === key);
  if (cell)
    return cell.kind === 'shared' || cell.eaters[0] === viewer
      ? { kind: 'cell', meal: cell }
      : null;
  const meal = own(persons, viewer)?.meals.find((m) => m.key === key);
  return meal ? { kind: 'personal', meal } : null;
}

const cellOf = (m: PlannedMeal): MealCell => ({
  key: m.key,
  date: m.date,
  meal: m.meal,
  kind: m.kind,
  eaters: m.eaters,
  cook: m.cook,
  minutes: m.minutes,
  packable: m.kind === 'lunchbox',
});

function swappedCell(m: PlannedMeal, r: PlannerRecipe): PlannedMeal {
  return {
    key: m.key,
    date: m.date,
    meal: m.meal,
    kind: m.kind,
    eaters: [...m.eaters],
    cook: m.cook,
    minutes: m.minutes,
    recipeId: r.id,
    // A swapped leftover becomes a fresh cook; a source keeps its batch (a broken leftover fails the gate).
    leftoverOf: null,
    cooksFor: m.leftoverOf === null ? [...m.cooksFor] : [m.key],
    why: swapWhy(r),
  };
}

function swappedPersonal(
  m: PersonalMeal,
  r: PlannerRecipe,
  withPlan: boolean,
  pref: PortionPref,
): PersonalMeal {
  // With a plan the recipe replaces the slot's equivalents at one serving, not measured here.
  return {
    key: m.key,
    date: m.date,
    slot: m.slot,
    recipeId: r.id,
    // Without a plan a filled slot already holds the usual portion (033b); an empty one takes it now.
    scale: withPlan ? 1 : m.recipeId !== null ? m.scale : pref.scale,
    items: [],
    gaps: [],
    fit: withPlan ? 'unverified' : null,
    why: withPlan ? ['unverified'] : swapWhy(r),
  };
}

/** The week's meals and every member's personal meals with `target` replaced by `recipe`. */
function substituted(
  input: PlannerInput,
  doc: Pick<WeekDoc, 'meals'>,
  persons: Persons,
  target: SwapTarget,
  viewer: PersonId,
  recipe: PlannerRecipe,
  prefs: Readonly<Record<PersonId, PortionPref>>,
): { meals: PlannedMeal[]; persons: Record<PersonId, PersonWeekDoc> } {
  if (target.kind === 'cell') {
    const next = swappedCell(target.meal, recipe);
    return {
      meals: doc.meals.map((m) => (m.key === next.key ? next : m)),
      persons: { ...persons },
    };
  }
  const mine = own(persons, viewer);
  const withPlan = input.eaters.some((e) => e.memberId === viewer && e.rules !== null);
  const next = swappedPersonal(
    target.meal,
    recipe,
    withPlan,
    prefs[viewer] ?? DEFAULT_PORTION_PREF,
  );
  const out: Record<PersonId, PersonWeekDoc> = { ...persons };
  if (mine)
    out[viewer] = { ...mine, meals: mine.meals.map((m) => (m.key === next.key ? next : m)) };
  return { meals: [...doc.meals], persons: out };
}

function candidates(
  input: PlannerInput,
  prepared: readonly PreparedEater[],
  target: SwapTarget,
  viewer: PersonId,
): PlannerRecipe[] {
  const current = target.meal.recipeId;
  if (target.kind === 'cell') {
    const cell = cellOf(target.meal);
    return input.recipes.filter(
      (r) => r.id !== current && eligible(r, cell, prepared, input.household).ok,
    );
  }
  const p = prepared.find((e) => e.eater.memberId === viewer);
  const tag = PERSONAL_SLOT_TAG[target.meal.slot];
  return input.recipes.filter(
    (r) =>
      r.id !== current &&
      r.tags.includes(tag) &&
      r.totalMinutes <= PERSONAL_LIMITS.maxMinutes &&
      r.equipment.every((e) => input.household.equipment.includes(e)) &&
      p !== undefined &&
      hardHit(p, r) === null,
  );
}

/**
 * Up to `limit` recipe ids `viewer` may put under `key` (spec 033d AC9), or `null` when the key is
 * not theirs to swap (`swapTarget`). A 030 cell offers recipes that pass `eligible` for every eater;
 * an own personal meal offers recipes tagged for its slot. Ranked: not used elsewhere this week,
 * not recent, fewer minutes, id; each one introduces no violation on the substituted week
 * (`introduced`: `checkAll` before and after, at most `SWAP_LIMITS.checks` checks), so a violation
 * the stored week already had from someone's later private change never empties the list.
 * `offered` narrows the candidates (the server passes unarchived recipes; `input.recipes` also
 * holds the week's archived ones so the gate still knows them). Pure and deterministic.
 */
export function swapOptions(
  input: PlannerInput,
  doc: Pick<WeekDoc, 'meals'>,
  persons: Persons,
  key: string,
  viewer: PersonId,
  limit: number = SWAP_LIMITS.options,
  offered: (recipeId: string) => boolean = () => true,
): readonly string[] | null {
  const target = swapTarget(doc, persons, key, viewer);
  if (!target) return null;
  const prepared = prepareEaters(input);
  // Only dishes the viewer may see: shared cells and their own single-eater cells. Another
  // member's individual or lunch-box dish may be hidden from them (AC6), and ranking on it would
  // reveal it through the order of the list.
  const used = new Set<string>();
  for (const m of doc.meals)
    if (m.key !== key && m.recipeId !== null && (m.kind === 'shared' || m.eaters[0] === viewer))
      used.add(m.recipeId);
  for (const m of own(persons, viewer)?.meals ?? [])
    if (m.key !== key && m.recipeId !== null) used.add(m.recipeId);
  const recent = new Set(input.recent.map((r) => r.recipeId));
  const ranked = candidates(input, prepared, target, viewer)
    .filter((r) => offered(r.id))
    .sort(
      (a, b) =>
        Number(used.has(a.id)) - Number(used.has(b.id)) ||
        Number(recent.has(a.id)) - Number(recent.has(b.id)) ||
        a.totalMinutes - b.totalMinutes ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
  const before = checkAll(...forCheck(doc, persons), input);
  const out: string[] = [];
  for (const r of ranked.slice(0, SWAP_LIMITS.checks)) {
    if (out.length >= limit) break;
    if (verdict(input, doc, persons, target, viewer, r, {}, prepared, before).gate === 'ok')
      out.push(r.id);
  }
  return out;
}

const hasOwn = <T>(o: Readonly<Record<string, T>>, k: string): T | undefined =>
  Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined;

const violationId = (v: Violation) => `${v.code}\u0000${v.key}\u0000${v.ruleId ?? ''}`;

/**
 * Whether `recipe` counts towards the weekly cap or `max` rule behind `v` for eater `p` (a rule the
 * swap cannot read, such as a food-group `max`, counts: fail closed).
 */
function countsFor(p: PreparedEater, v: Violation, recipe: PlannerRecipe | undefined): boolean {
  if (!recipe) return false;
  if (v.code === 'smallOkCap') return smallOkHit(p, recipe);
  const rule = (p.eater.rules?.rules ?? []).find((r) => r.kind === 'count' && r.id === v.ruleId);
  return rule?.kind === 'count' && rule.subject.type === 'tag'
    ? recipe.tags.includes(rule.subject.id)
    : true;
}

/**
 * The violations a swap introduces (spec 033d, ADR-042), so that a stored week already broken by
 * someone's later private change (a new plan, a sensitivity) neither blocks nor reveals itself on
 * the viewer's swaps. Counted after the swap: every shared violation and every other member's
 * violation that is not in `before` (code, key and rule), or that sits on the swapped key, or (on a
 * cell that member eats) a cap or `max` rule they already break that the new dish adds to; the
 * viewer's own violations always count (their own data). On an own single-eater cell or own
 * personal meal no other member's data is judged at all: the swap cannot touch it.
 */
function introduced(
  before: WeekCheck,
  after: WeekCheck,
  target: SwapTarget,
  viewer: PersonId,
  prepared: readonly PreparedEater[],
  oldRecipe: PlannerRecipe | undefined,
  newRecipe: PlannerRecipe,
): WeekCheck {
  const key = target.meal.key;
  const ids = (list: readonly Violation[] | undefined) => new Set((list ?? []).map(violationId));
  const priorShared = ids(before.shared);
  const shared = after.shared.filter((v) => v.key === key || !priorShared.has(violationId(v)));
  const ownTarget = target.kind === 'personal' || target.meal.kind !== 'shared';
  const personal: Record<PersonId, WeekCheck['personal'][PersonId]> = {};
  for (const [id, list] of Object.entries(after.personal)) {
    if (id === viewer) {
      personal[id] = list;
      continue;
    }
    if (ownTarget) continue;
    const prior = ids(hasOwn(before.personal, id));
    const p = prepared.find((e) => e.eater.memberId === id);
    const eats = target.meal.eaters.includes(id);
    const fresh = list.filter(
      (v) =>
        v.key === key ||
        !prior.has(violationId(v)) ||
        ((v.code === 'ruleMax' || v.code === 'smallOkCap') &&
          eats &&
          (!p || (countsFor(p, v, newRecipe) && !countsFor(p, v, oldRecipe)))),
    );
    if (fresh.length > 0) personal[id] = fresh;
  }
  return { shared, personal };
}

/** `recipe` under `target`: the substituted docs and the gate's answer on what the swap introduces. */
function verdict(
  input: PlannerInput,
  doc: Pick<WeekDoc, 'meals'>,
  persons: Persons,
  target: SwapTarget,
  viewer: PersonId,
  recipe: PlannerRecipe,
  prefs: Readonly<Record<PersonId, PortionPref>>,
  prepared: readonly PreparedEater[],
  before: WeekCheck,
) {
  const next = substituted(input, doc, persons, target, viewer, recipe, prefs);
  const after = checkAll(...forCheck({ meals: next.meals }, next.persons), input);
  const old = input.recipes.find((r) => r.id === target.meal.recipeId);
  const gate = swapGate(introduced(before, after, target, viewer, prepared, old, recipe), viewer);
  return { next, gate };
}

/**
 * The write gate's answer for `viewer` (ADR-042, spec 033 AC9): `othersCell` when only another
 * member's personal violations block the write (no key, rule or member is ever returned), else
 * `invalid` (shared or the viewer's own violations).
 */
export function swapGate(check: WeekCheck, viewer: PersonId): 'ok' | 'othersCell' | 'invalid' {
  if (isWeekValid(check)) return 'ok';
  const mine = Object.prototype.hasOwnProperty.call(check.personal, viewer)
    ? (check.personal[viewer] ?? [])
    : [];
  return check.shared.length > 0 || mine.length > 0 ? 'invalid' : 'othersCell';
}

export type SwapResult =
  | {
      readonly ok: true;
      readonly kind: EditKind;
      readonly household: WeekDoc;
      /** Only the person docs that changed: the viewer's for a personal meal, eaters with a plan for a cell. */
      readonly persons: Readonly<Record<PersonId, PersonWeekDoc>>;
    }
  | { readonly ok: false; readonly error: 'notFound' | 'notAnOption' | 'othersCell' | 'invalid' };

/**
 * `viewer` puts `recipeId` under `key` (spec 033d AC9): only an id in the current
 * `swapOptions(...)` list is accepted; anything else, including an eligible recipe ranked below the
 * list, is `notAnOption`, so the write reveals nothing beyond the list. The substituted week is then
 * re-gated on what the swap introduces (`checkAll` before and after): another member's violations
 * alone are `othersCell`, shared or own ones `notAnOption`. A cell's household servings (and the
 * private `Serving` of each eater with a plan) are recomputed; approvals follow `afterEdit` (AC7).
 * `memberIds` is the household membership, `prefs` each member's usual portion (031b).
 */
export function applySwap(
  input: PlannerInput,
  doc: WeekDoc,
  persons: Persons,
  memberIds: readonly PersonId[],
  key: string,
  viewer: PersonId,
  recipeId: string,
  prefs: Readonly<Record<PersonId, PortionPref>>,
  offered: (recipeId: string) => boolean = () => true,
): SwapResult {
  const target = swapTarget(doc, persons, key, viewer);
  if (!target) return { ok: false, error: 'notFound' };
  const listed = swapOptions(input, doc, persons, key, viewer, SWAP_LIMITS.options, offered);
  const recipe = listed?.includes(recipeId)
    ? input.recipes.find((r) => r.id === recipeId)
    : undefined;
  if (!recipe) return { ok: false, error: 'notAnOption' };
  const prepared = prepareEaters(input);
  const before = checkAll(...forCheck(doc, persons), input);
  const { next, gate } = verdict(
    input,
    doc,
    persons,
    target,
    viewer,
    recipe,
    prefs,
    prepared,
    before,
  );
  if (gate === 'invalid') return { ok: false, error: 'notAnOption' };
  if (gate !== 'ok') return { ok: false, error: gate };

  if (target.kind === 'personal') {
    const mine = next.persons[viewer];
    if (!mine) return { ok: false, error: 'invalid' };
    return { ok: true, kind: 'personal', household: doc, persons: { [viewer]: mine } };
  }

  const cell = next.meals.find((m) => m.key === key) ?? target.meal;
  const changed: Record<PersonId, PersonWeekDoc> = {};
  const own: Record<PersonId, Serving> = {};
  for (const memberId of cell.eaters) {
    const e = input.eaters.find((x) => x.memberId === memberId);
    const p = prepared.find((x) => x.eater.memberId === memberId);
    const stored = hasOwn(persons, memberId);
    if (e?.rules && p && stored) {
      const serving = cellServing(p, recipe, cell);
      const servings = stored.servings.some((s) => s.key === key)
        ? stored.servings.map((s) => (s.key === key ? serving : s))
        : [...stored.servings, serving];
      changed[memberId] = { ...stored, servings };
      own[memberId] = serving;
    }
  }
  const served = householdServingsFor(cell, recipe, (id) => hasOwn(own, id), prefs, input);
  if (!served.ok) return { ok: false, error: 'invalid' };
  const fresh = served.value;
  const servings: HouseholdServing[] = next.meals.flatMap((m) =>
    m.key === key ? fresh : doc.servings.filter((s) => s.mealKey === m.key),
  );
  const byId = new Map(input.recipes.map((r) => [r.id, r]));
  const picked = next.meals.flatMap((m) => {
    const r = m.recipeId === null ? undefined : byId.get(m.recipeId);
    return r ? [r] : [];
  });
  const household = afterEdit(
    {
      ...doc,
      meals: next.meals,
      servings,
      stats: {
        cells: doc.stats.cells,
        filled: picked.length,
        known: picked.filter((r) => r.known).length,
        newDistinct: new Set(picked.filter((r) => !r.known).map((r) => r.id)).size,
      },
    },
    memberIds,
    viewer,
    cell.kind,
  );
  return { ok: true, kind: cell.kind, household, persons: changed };
}
