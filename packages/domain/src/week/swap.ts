import type { PersonId } from '../context/types';
import { daysBetween } from '../dates';
import { isWeekValid } from '../planner/check';
import {
  eligible,
  hardHit,
  prepareEaters,
  smallOkHit,
  type PreparedEater,
} from '../planner/eligible';
import { cellServing, householdServingsFor, swapWhy } from '../planner/generate';
import { FIT_EPSILON, PERSONAL_LIMITS } from '../planner/bounds';
import { cooksForOf, leftoverState } from '../planner/leftovers';
import { checkAll, PERSONAL_SLOT_TAG, personalOverages } from '../planner/personal';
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
import { FREEZES_TAG } from '../recipes/types';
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
  doc: Pick<WeekDoc, 'meals' | 'ahead'>,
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

/**
 * The cells a swap of `target` writes (032c AC8): a fresh cook and every leftover whose chain root
 * it is (from `leftoverOf` via `cooksForOf`, never a stored `cooksFor`), the cook first; a leftover
 * alone (it is detached); nothing for a personal meal.
 */
function groupOf(
  doc: Pick<WeekDoc, 'meals' | 'ahead'>,
  target: SwapTarget,
): readonly PlannedMeal[] {
  if (target.kind !== 'cell') return [];
  const m = target.meal;
  if (m.leftoverOf !== null) return [m];
  // 032e: a cook's leftovers include its meals ahead (next week), which follow it too.
  const all = [...doc.meals, ...(doc.ahead ?? [])];
  const i = all.findIndex((x) => x.key === m.key);
  const keys = new Set(cooksForOf(all)[i] ?? []);
  return [m, ...all.filter((x) => x.key !== m.key && keys.has(x.key))];
}

const cellFields = (m: PlannedMeal) => ({
  key: m.key,
  date: m.date,
  meal: m.meal,
  kind: m.kind,
  eaters: [...m.eaters],
  cook: m.cook,
  minutes: m.minutes,
});

/** The swapped cell itself: always a fresh cook (a swapped leftover is detached, 032c AC8). */
function swappedCell(m: PlannedMeal, r: PlannerRecipe): PlannedMeal {
  // `cooksFor` is recomputed for the whole week once every cell is in place.
  return { ...cellFields(m), recipeId: r.id, leftoverOf: null, cooksFor: [m.key], why: swapWhy(r) };
}

/** A leftover of the swapped cook: it follows the new dish and stays a leftover (032c AC8). */
function followingLeftover(m: PlannedMeal, r: PlannerRecipe): PlannedMeal {
  return {
    ...cellFields(m),
    recipeId: r.id,
    leftoverOf: m.leftoverOf,
    cooksFor: [],
    why: ['leftover'],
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
  doc: Pick<WeekDoc, 'meals' | 'ahead'>,
  persons: Persons,
  target: SwapTarget,
  viewer: PersonId,
  recipe: PlannerRecipe,
  prefs: Readonly<Record<PersonId, PortionPref>>,
): {
  meals: PlannedMeal[];
  ahead?: PlannedMeal[];
  persons: Record<PersonId, PersonWeekDoc>;
} {
  if (target.kind === 'cell') {
    const group = new Set(groupOf(doc, target).map((m) => m.key));
    const swap = (m: PlannedMeal) =>
      !group.has(m.key)
        ? m
        : m.key === target.meal.key
          ? swappedCell(m, recipe)
          : followingLeftover(m, recipe);
    const meals = doc.meals.map(swap);
    const ahead = doc.ahead?.map(swap);
    // 032c: never trust a stored `cooksFor`; derive every one from `leftoverOf` after the write
    // (032e: over the week and its meals ahead).
    const all = [...meals, ...(ahead ?? [])];
    const covers = cooksForOf(all);
    const fixed = all.map((m, i) => {
      const cooksFor = covers[i] ?? [m.key];
      return JSON.stringify(cooksFor) === JSON.stringify(m.cooksFor)
        ? m
        : { ...m, cooksFor: [...cooksFor] };
    });
    return {
      meals: fixed.slice(0, meals.length),
      ...(ahead ? { ahead: fixed.slice(meals.length) } : {}),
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
  group: readonly PlannedMeal[],
): PlannerRecipe[] {
  const current = target.meal.recipeId;
  if (target.kind === 'cell') {
    const m = target.meal;
    // A leftover is offered fresh dishes only where one can be cooked: time, or a lunch box.
    if (m.leftoverOf !== null && m.minutes === 0 && m.kind !== 'lunchbox') return [];
    const cell = cellOf(m);
    const [, ...leftovers] = group;
    const { rhythm } = input.household;
    // A cook's leftovers follow it (032c AC8): the dish must also be valid reheated on each of them,
    // within the fridge days, or from the freezer when it `freezes`.
    return input.recipes.filter(
      (r) =>
        r.id !== current &&
        eligible(r, cell, prepared, input.household).ok &&
        leftovers.every(
          (l) =>
            leftoverState(daysBetween(m.date, l.date), rhythm, r.tags.includes(FREEZES_TAG)) !==
              'expired' && eligible(r, cellOf(l), prepared, input.household, { reheat: true }).ok,
        ),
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
 * on a fresh cook with leftovers, also reheated on every leftover within its age (they follow the
 * dish, 032c AC8); on a leftover, fresh dishes only when it has cooking time or is a lunch box (the
 * write detaches it). An own personal meal offers recipes tagged for its slot. Ranked: not used elsewhere this week,
 * not recent, fewer minutes, id; each one introduces no violation on the substituted week
 * (`introduced`: `checkAll` before and after, at most `SWAP_LIMITS.checks` checks), so a violation
 * the stored week already had from someone's later private change never empties the list.
 * `offered` narrows the candidates (the server passes unarchived recipes; `input.recipes` also
 * holds the week's archived ones so the gate still knows them). Pure and deterministic.
 */
export function swapOptions(
  input: PlannerInput,
  doc: Pick<WeekDoc, 'meals' | 'ahead'>,
  persons: Persons,
  key: string,
  viewer: PersonId,
  limit: number = SWAP_LIMITS.options,
  offered: (recipeId: string) => boolean = () => true,
): readonly string[] | null {
  const target = swapTarget(doc, persons, key, viewer);
  if (!target) return null;
  const prepared = prepareEaters(input);
  const before = checkAll(...forCheck(doc, persons), input);
  const out: string[] = [];
  for (const r of ranked(input, doc, persons, target, viewer, prepared, offered).slice(
    0,
    SWAP_LIMITS.checks,
  )) {
    if (out.length >= limit) break;
    if (verdict(input, doc, persons, target, viewer, r, {}, prepared, before).gate === 'ok')
      out.push(r.id);
  }
  return out;
}

/** The candidates for `target`, in `swapOptions` order, before the gate. */
function ranked(
  input: PlannerInput,
  doc: Pick<WeekDoc, 'meals' | 'ahead'>,
  persons: Persons,
  target: SwapTarget,
  viewer: PersonId,
  prepared: readonly PreparedEater[],
  offered: (recipeId: string) => boolean,
): PlannerRecipe[] {
  const key = target.meal.key;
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
  return candidates(input, prepared, target, viewer, groupOf(doc, target))
    .filter((r) => offered(r.id))
    .sort(
      (a, b) =>
        Number(used.has(a.id)) - Number(used.has(b.id)) ||
        Number(recent.has(a.id)) - Number(recent.has(b.id)) ||
        a.totalMinutes - b.totalMinutes ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
}

/**
 * Whether "Desfazer" can put `previous` back under `key` after a swap (spec 033d, DR-30), judged on
 * the swapped docs with one gate check instead of a second `swapOptions`: `previous` must rank in
 * the first `SWAP_LIMITS.options` candidates (so `swapOptions` lists it whenever it passes, however
 * many before it fail) and pass the gate. False negatives only hide the button.
 */
function restorable(
  input: PlannerInput,
  doc: Pick<WeekDoc, 'meals' | 'ahead'>,
  persons: Persons,
  key: string,
  viewer: PersonId,
  previous: string,
  offered: (recipeId: string) => boolean,
): boolean {
  const target = swapTarget(doc, persons, key, viewer);
  if (!target) return false;
  const prepared = prepareEaters(input);
  const top = ranked(input, doc, persons, target, viewer, prepared, offered).slice(
    0,
    SWAP_LIMITS.options,
  );
  const recipe = top.find((r) => r.id === previous);
  if (!recipe) return false;
  const before = checkAll(...forCheck(doc, persons), input);
  return verdict(input, doc, persons, target, viewer, recipe, {}, prepared, before).gate === 'ok';
}

const hasOwn = <T>(o: Readonly<Record<string, T>>, k: string): T | undefined =>
  Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined;

const violationId = (v: Violation) => `${v.code}\u0000${v.key}\u0000${v.ruleId ?? ''}`;

const AGGREGATE = new Set<Violation['code']>(['ruleMax', 'smallOkCap']);

/**
 * How much more the new dish than the old one adds, for eater `p`, to the weekly `smallOk` cap
 * (`ruleId` undefined) or to the count rule `ruleId`, on a cell `p` eats: > 0 when the swap raises
 * that total. A shared lunch or dinner adds 1 to a tag rule it carries, the plan's own portions for
 * its slot to a group rule (the same for any filled dish) and 1 to the cap if it is a `smallOk`
 * dish. A rule the swap cannot read counts as raised (fail closed).
 */
function raises(
  p: PreparedEater | undefined,
  ruleId: string | undefined,
  oldRecipe: PlannerRecipe | undefined,
  newRecipe: PlannerRecipe,
): boolean {
  if (!p) return true;
  if (ruleId === undefined)
    return smallOkHit(p, newRecipe) && !(oldRecipe !== undefined && smallOkHit(p, oldRecipe));
  const rule = (p.eater.rules?.rules ?? []).find((r) => r.kind === 'count' && r.id === ruleId);
  if (rule?.kind !== 'count') return true;
  if (rule.subject.type === 'group') return oldRecipe === undefined;
  const tag = rule.subject.id;
  return newRecipe.tags.includes(tag) && !(oldRecipe?.tags.includes(tag) ?? false);
}

/**
 * Whether a shared-cell swap makes another member's (opaque) violation state worse (spec 033d,
 * ADR-067). Cell-level violations (a dish they cannot eat, a portion off their plan, a broken
 * personal meal) are worse when one is absent from the baseline (code, key, rule) or sits on the
 * swapped key. A weekly cap or `max` rule is judged on its total, not on which cell reports it
 * (`checkWeek` flags only the first dish over a limit, so the flagged cell moves when an earlier
 * one changes): the overage grows exactly when the new dish adds more to that total than the old
 * one did and the total is over the limit after the swap. A dish that keeps or lowers every total
 * is never refused for a cap or `max` rule, however broken the stored week already is.
 */
function worseFor(
  before: readonly Violation[] | undefined,
  after: readonly Violation[],
  p: PreparedEater | undefined,
  keys: ReadonlySet<string>,
  dates: ReadonlySet<string>,
  dateOf: (key: string) => string | undefined,
  cellKeys: ReadonlySet<string>,
  oldRecipe: PlannerRecipe | undefined,
  newRecipe: PlannerRecipe,
): boolean {
  const prior = new Set((before ?? []).map(violationId));
  const perDay = (ruleId: string) => {
    const rule = (p?.eater.rules?.rules ?? []).find((r) => r.kind === 'count' && r.id === ruleId);
    // Only a known per-day rule is judged by day; anything else fails closed (any day).
    return rule?.kind === 'count' && rule.per === 'day';
  };
  // Same period as the swapped cell: any day for the cap and weekly rules, else the cell's date
  // (an unknown key or rule counts as the same period: fail closed).
  const samePeriod = (v: Violation, ruleId: string | undefined) => {
    if (ruleId === undefined || !perDay(ruleId)) return true;
    const d = dateOf(v.key);
    return d === undefined || dates.has(d);
  };
  for (const v of after) {
    if (AGGREGATE.has(v.code)) continue;
    if (keys.has(v.key) || !prior.has(violationId(v))) return true;
  }
  const over = (ruleId: string | undefined) =>
    after.some((v) =>
      ruleId === undefined
        ? v.code === 'smallOkCap'
        : v.code === 'ruleMax' &&
          samePeriod(v, ruleId) &&
          // A personal meal reports only the first `max` it breaks, so it may stand for this rule.
          (v.ruleId === ruleId || !cellKeys.has(v.key)),
    );
  if (raises(p, undefined, oldRecipe, newRecipe) && over(undefined)) return true;
  const ruleIds = new Set<string>();
  for (const r of p?.eater.rules?.rules ?? [])
    if (r.kind === 'count' && r.max !== undefined) ruleIds.add(r.id);
  for (const v of after) if (v.code === 'ruleMax' && v.ruleId !== undefined) ruleIds.add(v.ruleId);
  for (const id of ruleIds) if (raises(p, id, oldRecipe, newRecipe) && over(id)) return true;
  return false;
}

/**
 * The violations a swap introduces (spec 033d, ADR-042), so that a stored week already broken by
 * someone's later private change (a new plan, a sensitivity) neither blocks nor reveals itself on
 * the viewer's swaps. Counted after the swap: every shared violation not in `before` (code, key and
 * rule) or on the swapped key; for each member who eats the swapped meal (the viewer included),
 * all of their violations when the swap makes their state worse (`worseFor`, and for the viewer's
 * own personal meal `ownGrew`: one of their `max` overages grows), none otherwise; for a
 * member who does not eat it, only a violation new to their baseline. On an own single-eater cell
 * or own personal meal the other member does not eat it, and the swap cannot add a violation of
 * theirs, so none of their data blocks it. Exported for its unit test only (not from the index).
 */
export function introduced(
  before: WeekCheck,
  after: WeekCheck,
  target: SwapTarget,
  viewer: PersonId,
  prepared: readonly PreparedEater[],
  next: { meals: readonly PlannedMeal[]; persons: Readonly<Record<PersonId, PersonWeekDoc>> },
  oldRecipe: PlannerRecipe | undefined,
  newRecipe: PlannerRecipe,
  ownGrew: boolean,
  group: readonly PlannedMeal[] = target.kind === 'cell' ? [target.meal] : [],
): WeekCheck {
  // Every cell the swap writes (a cook and its leftovers, 032c) counts as swapped.
  const written = target.kind === 'cell' ? group : [];
  const keys = new Set([target.meal.key, ...written.map((m) => m.key)]);
  const priorShared = new Set(before.shared.map(violationId));
  const shared = after.shared.filter((v) => keys.has(v.key) || !priorShared.has(violationId(v)));
  const cellDates = new Map(next.meals.map((m) => [m.key, m.date]));
  const cellKeys = new Set(cellDates.keys());
  const personal: Record<PersonId, WeekCheck['personal'][PersonId]> = {};
  const eats = (id: PersonId) =>
    target.kind === 'personal'
      ? id === viewer
      : [target.meal, ...written].some((m) => m.eaters.includes(id));
  for (const [id, list] of Object.entries(after.personal)) {
    if (list.length === 0) continue;
    const theirs = new Map((hasOwn(next.persons, id)?.meals ?? []).map((m) => [m.key, m.date]));
    const dateOf = (k: string) => cellDates.get(k) ?? theirs.get(k);
    const p = prepared.find((e) => e.eater.memberId === id);
    // An eater, the viewer included, is judged on whether the swap makes their state worse, so a
    // stored violation (e.g. after a new allergy) never blocks swapping each offender out. Someone
    // who does not eat the meal, the viewer included, is not touched by it: only a new violation
    // of theirs counts.
    // Each eater is judged only on the written cells they eat (028b): a follower another member
    // eats (their lunch box) never puts its date or key in this member's period.
    const eaten =
      target.kind === 'personal'
        ? [target.meal]
        : [target.meal, ...written].filter((m) => m.eaters.includes(id));
    const worse = eats(id)
      ? worseFor(
          hasOwn(before.personal, id),
          list,
          p,
          new Set(eaten.map((m) => m.key)),
          new Set(eaten.map((m) => m.date)),
          dateOf,
          cellKeys,
          oldRecipe,
          newRecipe,
        ) ||
        (id === viewer && ownGrew)
      : list.some(
          (v) => !new Set((hasOwn(before.personal, id) ?? []).map(violationId)).has(violationId(v)),
        );
    if (worse) personal[id] = list;
  }
  return { shared, personal };
}

/**
 * Whether a swap of the viewer's own personal meal grows one of the viewer's `max` overages (028b).
 * `worseFor` reads a group rule as unchanged by any filled dish, which holds for a lunch or dinner
 * (the plan's portions) but not for a personal meal (the recipe's portions), so the totals are
 * compared here: a new or larger overage is refused, a lower one is not. (The `smallOk` cap counts
 * 1 per dish anywhere, so `worseFor` judges it exactly.)
 */
function ownOverageGrew(
  input: PlannerInput,
  doc: Pick<WeekDoc, 'meals' | 'ahead'>,
  persons: Persons,
  next: { meals: readonly PlannedMeal[]; persons: Readonly<Record<PersonId, PersonWeekDoc>> },
  viewer: PersonId,
): boolean {
  const overages = (d: Pick<WeekDoc, 'meals'>, ps: Persons) => {
    const [week, personal] = forCheck(d, ps);
    return personalOverages(week, hasOwn(personal, viewer) ?? [], viewer, input);
  };
  const before = overages(doc, persons);
  const after = overages({ meals: next.meals }, next.persons);
  return [...after].some(([k, n]) => n > (before.get(k) ?? 0) + FIT_EPSILON);
}

/** `recipe` under `target`: the substituted docs and the gate's answer on what the swap introduces. */
function verdict(
  input: PlannerInput,
  doc: Pick<WeekDoc, 'meals' | 'ahead'>,
  persons: Persons,
  target: SwapTarget,
  viewer: PersonId,
  recipe: PlannerRecipe,
  prefs: Readonly<Record<PersonId, PortionPref>>,
  prepared: readonly PreparedEater[],
  before: WeekCheck,
) {
  const next = substituted(input, doc, persons, target, viewer, recipe, prefs);
  const after = checkAll(...forCheck(next, next.persons), input);
  const old = input.recipes.find((r) => r.id === target.meal.recipeId);
  const gate = swapGate(
    introduced(
      before,
      after,
      target,
      viewer,
      prepared,
      next,
      old,
      recipe,
      target.kind === 'personal' && ownOverageGrew(input, doc, persons, next, viewer),
      groupOf(doc, target),
    ),
    viewer,
  );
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
      /**
       * Whether a re-swap to the previous recipe would be accepted and restore the meal exactly
       * ("Desfazer"): never for a leftover (it comes back as a fresh cook) or a personal meal
       * measured against the viewer's plan (its equivalents and fit are not restored).
       */
      readonly undo: boolean;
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

  const previous = target.meal.recipeId;
  const withPlan = input.eaters.some((e) => e.memberId === viewer && e.rules !== null);
  const undoFor = (household: Pick<WeekDoc, 'meals' | 'ahead'>, changed: Persons) =>
    previous !== null &&
    (target.kind === 'personal' ? !withPlan : target.meal.leftoverOf === null) &&
    restorable(input, household, { ...persons, ...changed }, key, viewer, previous, offered);

  if (target.kind === 'personal') {
    const mine = next.persons[viewer];
    if (!mine) return { ok: false, error: 'invalid' };
    const changed = { [viewer]: mine };
    return {
      ok: true,
      kind: 'personal',
      household: doc,
      persons: changed,
      undo: undoFor(doc, changed),
    };
  }

  // The swapped cook and every leftover that follows it (032c), each sized for its own slot.
  const group = new Set(groupOf(doc, target).map((m) => m.key));
  const both = [...next.meals, ...(next.ahead ?? [])];
  const cells = both.filter((m) => group.has(m.key));
  const cell = cells.find((m) => m.key === key) ?? target.meal;
  const changed: Record<PersonId, PersonWeekDoc> = {};
  const fresh = new Map<string, HouseholdServing[]>();
  for (const c of cells) {
    const own: Record<PersonId, Serving> = {};
    for (const memberId of c.eaters) {
      const e = input.eaters.find((x) => x.memberId === memberId);
      const p = prepared.find((x) => x.eater.memberId === memberId);
      const stored = hasOwn(changed, memberId) ?? hasOwn(persons, memberId);
      if (e?.rules && p && stored) {
        const serving = cellServing(p, recipe, c);
        const servings = stored.servings.some((s) => s.key === c.key)
          ? stored.servings.map((s) => (s.key === c.key ? serving : s))
          : [...stored.servings, serving];
        changed[memberId] = { ...stored, servings };
        own[memberId] = serving;
      }
    }
    const served = householdServingsFor(c, recipe, (id) => hasOwn(own, id), prefs, input);
    if (!served.ok) return { ok: false, error: 'invalid' };
    fresh.set(c.key, served.value);
  }
  const servings: HouseholdServing[] = both.flatMap(
    (m) => fresh.get(m.key) ?? doc.servings.filter((s) => s.mealKey === m.key),
  );
  const byId = new Map(input.recipes.map((r) => [r.id, r]));
  const picked = next.meals.flatMap((m) => {
    const r = m.recipeId === null ? undefined : byId.get(m.recipeId);
    return r ? [r] : [];
  });
  // A cook's leftover on a shared cell changes household data too (approvals follow it).
  const kind = cells.some((m) => m.kind === 'shared') ? 'shared' : cell.kind;
  const household = afterEdit(
    {
      ...doc,
      meals: next.meals,
      ...(next.ahead ? { ahead: next.ahead } : {}),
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
    kind,
  );
  return {
    ok: true,
    kind,
    household,
    persons: changed,
    undo: undoFor(household, changed),
  };
}
