import type { Meal, PersonId } from '../context/types';
import type { IsoDate } from '../dates';
import { PLAN_BOUNDS } from '../plan-rules/bounds';
import { effectiveTolerance, exchangeBand, slotsFor } from '../plan-rules/tolerance';
import {
  SLOT_ORDER,
  type CountRule,
  type DayType,
  type PlanRulesContent,
  type Slot,
  type SlotKind,
} from '../plan-rules/types';
import { hashString, nextFloat, seedRng, type RngState } from '../random';
import type { PlannerRecipe, RecipeTag } from '../recipes/types';
import { SENSITIVITIES, type Sensitivity } from '../sensitivities';
import {
  FIT_EPSILON,
  NO_PLAN_SLOTS_DEFAULT,
  PERSONAL_LIMITS as L,
  PLANNER_QUOTAS as Q,
  PLANNER_WEIGHTS as W,
  PORTION_SCALE,
  SMALL_OK_WEEKLY_CAP_DEFAULT,
} from './bounds';
import { checkWeek } from './check';
import { hardHit, prepareEaters, smallOkHit, type PreparedEater } from './eligible';
import { exceeds, fitRecipe, scoreAt, type Fit } from './fit';
import {
  portionsWith,
  recipeProfile,
  slotNeeds,
  type RecipePortions,
  type SlotNeeds,
} from './needs';
import {
  PERSONAL_SLOTS,
  type CheckedMeal,
  type CheckedPersonalMeal,
  type DietWhy,
  type Gap,
  type PersonalItem,
  type PersonalMeal,
  type PersonalSlot,
  type PersonalViolationCode,
  type PlannedExtra,
  type PlannerInput,
  type SharedWhy,
  type Violation,
  type WeekCheck,
} from './types';

/** The recipe tag a personal slot asks for (026's vocabulary). */
export const PERSONAL_SLOT_TAG: Readonly<Record<PersonalSlot, RecipeTag>> = {
  breakfast: 'breakfast',
  midMorning: 'snack',
  afternoonSnack: 'snack',
  supper: 'snack',
  preWorkout: 'snack',
  postWorkout: 'snack',
};

export const personalKey = (date: IsoDate, slot: PersonalSlot, memberId: PersonId): string =>
  `${date}:${slot}:${memberId}`;

const isPersonal = (k: SlotKind): k is PersonalSlot =>
  (PERSONAL_SLOTS as readonly string[]).includes(k);

/** One personal slot to plan (or judge) for one person on one date. */
interface SlotPlan {
  readonly key: string;
  readonly date: IsoDate;
  readonly dayType: DayType;
  readonly slot: PersonalSlot;
  /** The plan's slot, `null` without a plan. */
  readonly def: Slot | null;
  readonly needs: SlotNeeds | null;
}

/** A shared or individual lunch/dinner this person eats. */
export interface EatenMeal {
  readonly date: IsoDate;
  readonly meal: Meal;
  readonly recipe: PlannerRecipe;
  /** 032f: a soup starter or dessert served with the meal; counts its tags, not the slot's groups. */
  readonly extra?: boolean;
}

/** What one meal adds to the person's weekly tallies. */
interface Dish {
  readonly date: IsoDate;
  readonly tags: readonly string[];
  /** Portions per plan group (only groups some count rule names). */
  readonly groups: ReadonlyMap<string, number>;
  readonly smallOk: boolean;
}

/** One person's planning context: their plan, rules and running weekly counts. Private. */
interface Person {
  readonly p: PreparedEater;
  readonly input: PlannerInput;
  readonly rules: PlanRulesContent | null;
  readonly countRules: readonly CountRule[];
  readonly bucketOfGroup: ReadonlyMap<string, number>;
  readonly cap: number;
  readonly dates: readonly IsoDate[];
  readonly counts: Map<string, number>;
  smallOk: number;
  readonly portions: Map<PlannerRecipe, RecipePortions>;
  readonly fits: Map<PlannerRecipe, Map<SlotNeeds, Fit>>;
}

function person(p: PreparedEater, input: PlannerInput): Person {
  const rules = p.eater.rules;
  const bucketOfGroup = new Map<string, number>();
  p.buckets.forEach((b, i) => {
    for (const g of b.groups) bucketOfGroup.set(g, i);
  });
  return {
    p,
    input,
    rules,
    countRules: (rules?.rules ?? []).filter((r): r is CountRule => r.kind === 'count'),
    bucketOfGroup,
    cap: p.eater.smallOkWeeklyCap ?? SMALL_OK_WEEKLY_CAP_DEFAULT,
    dates: input.days.map((d) => d.date),
    counts: new Map(),
    smallOk: 0,
    portions: new Map(),
    fits: new Map(),
  };
}

const dayTypeOf = (x: Person, date: IsoDate): DayType =>
  x.p.eater.dayTypes[x.dates.indexOf(date)] ?? 'rest';

/** The person's personal slots, in date then `SLOT_ORDER` order (one per kind and date). */
function slotPlans(x: Person): SlotPlan[] {
  const id = x.p.eater.memberId;
  const needsCache = new Map<string, SlotNeeds | null>();
  const out: SlotPlan[] = [];
  for (const date of x.dates) {
    const dayType = dayTypeOf(x, date);
    if (x.rules) {
      const seen = new Set<PersonalSlot>();
      for (const def of slotsFor(x.rules, dayType)) {
        if (!isPersonal(def.kind) || seen.has(def.kind)) continue;
        seen.add(def.kind);
        const k = `${dayType}:${def.kind}`;
        if (!needsCache.has(k))
          needsCache.set(k, slotNeeds(x.rules, x.p.buckets, dayType, def.kind));
        const needs = needsCache.get(k) ?? null;
        out.push({
          key: personalKey(date, def.kind, id),
          date,
          dayType,
          slot: def.kind,
          def,
          needs,
        });
      }
    } else {
      const own = new Set(x.p.eater.personalSlots ?? NO_PLAN_SLOTS_DEFAULT);
      for (const slot of PERSONAL_SLOTS)
        if (own.has(slot))
          out.push({
            key: personalKey(date, slot, id),
            date,
            dayType,
            slot,
            def: null,
            needs: null,
          });
    }
  }
  return out;
}

const periodKey = (rule: CountRule, date: IsoDate) =>
  `${rule.id}\u0000${rule.per === 'day' ? date : 'week'}`;

const contribution = (rule: CountRule, dish: Dish): number =>
  rule.subject.type === 'tag'
    ? dish.tags.includes(rule.subject.id)
      ? 1
      : 0
    : (dish.groups.get(rule.subject.id) ?? 0);

/** The first count rule whose `max` this dish would break (hard, never relaxed). */
function overMax(x: Person, dish: Dish): CountRule | undefined {
  for (const rule of x.countRules) {
    if (rule.max === undefined) continue;
    const c = contribution(rule, dish);
    if (c > 0 && (x.counts.get(periodKey(rule, dish.date)) ?? 0) + c > rule.max + FIT_EPSILON)
      return rule;
  }
  return undefined;
}

function tally(x: Person, dish: Dish): void {
  for (const rule of x.countRules) {
    const c = contribution(rule, dish);
    if (c > 0) {
      const k = periodKey(rule, dish.date);
      x.counts.set(k, (x.counts.get(k) ?? 0) + c);
    }
  }
  if (dish.smallOk) x.smallOk += 1;
}

const smallOkFull = (x: Person, dish: Dish) => dish.smallOk && x.smallOk + 1 > x.cap;

/** Groups some count rule names, with zero portions (filled per dish). */
const groupRuleIds = (x: Person): readonly string[] => [
  ...new Set(x.countRules.filter((r) => r.subject.type === 'group').map((r) => r.subject.id)),
];

/**
 * A lunch or dinner as a dish: its tags, the plan's own prescribed portions of each group for that
 * meal's slot (031 sizes the serving to the plan, so this is the baseline for group rules), and
 * whether it is a `smallOk` dish.
 */
function eatenDish(x: Person, m: EatenMeal): Dish {
  const groups = new Map<string, number>();
  const def =
    x.rules && m.extra !== true
      ? slotsFor(x.rules, dayTypeOf(x, m.date)).find((s) => s.kind === m.meal)
      : undefined;
  for (const ex of def?.exchanges ?? [])
    groups.set(ex.groupId, (groups.get(ex.groupId) ?? 0) + ex.portions);
  return { date: m.date, tags: m.recipe.tags, groups, smallOk: smallOkHit(x.p, m.recipe) };
}

function portionsOf(x: Person, recipe: PlannerRecipe): RecipePortions | null {
  if (!x.p.index) return null;
  let r = x.portions.get(recipe);
  if (!r) {
    r = portionsWith(x.p.index, recipe, recipeProfile(recipe));
    x.portions.set(recipe, r);
  }
  return r;
}

function fitOf(x: Person, recipe: PlannerRecipe, needs: SlotNeeds): Fit {
  let m = x.fits.get(recipe);
  if (!m) {
    m = new Map();
    x.fits.set(recipe, m);
  }
  let f = m.get(needs);
  if (!f) {
    const r = portionsOf(x, recipe);
    f = r ? fitRecipe(r, needs) : { ok: false };
    m.set(needs, f);
  }
  return f;
}

/** Group portions of a recipe at `scale` (its whole bucket: conservative for `max`) plus items. */
function dishOf(
  x: Person,
  date: IsoDate,
  recipe: PlannerRecipe | null,
  scale: number,
  items: readonly PersonalItem[],
  itemsSmallOk: boolean,
): Dish {
  const groups = new Map<string, number>();
  const r = recipe ? portionsOf(x, recipe) : null;
  for (const g of groupRuleIds(x)) {
    const b = x.bucketOfGroup.get(g);
    let n = r && b !== undefined ? scale * (r.portions[b] ?? 0) : 0;
    for (const i of items) if (i.groupId === g) n += i.portions;
    if (n > 0) groups.set(g, n);
  }
  return {
    date,
    tags: recipe?.tags ?? [],
    groups,
    smallOk: itemsSmallOk || (recipe !== null && smallOkHit(x.p, recipe)),
  };
}

/** A food's allergens; a food with no entry (or no id) contains everything (fail closed). */
function foodContains(input: PlannerInput, foodId: string | undefined): readonly Sensitivity[] {
  if (foodId === undefined || !Object.prototype.hasOwnProperty.call(input.containsOfFood, foodId))
    return SENSITIVITIES;
  return input.containsOfFood[foodId] ?? SENSITIVITIES;
}

/** A hard hit for one equivalent: a hard sensitivity, or an excluded (or unidentifiable) food. */
function foodHit(x: Person, foodId: string | undefined): 'sensitivity' | 'excluded' | null {
  if (foodContains(x.input, foodId).some((c) => x.p.hard.has(c))) return 'sensitivity';
  const excl = x.p.excludedFoods;
  if (foodId === undefined ? excl.size > 0 : excl.has(foodId)) return 'excluded';
  return null;
}

const foodSmallOk = (x: Person, foodId: string | undefined) =>
  foodContains(x.input, foodId).some((c) => x.p.smallOk.has(c));

/** Portions per bucket of a list of items (unbucketed groups are not counted). */
function itemPortions(x: Person, items: readonly PersonalItem[], base?: readonly number[]) {
  const out = Array.from({ length: x.p.buckets.length }, (_, i) => base?.[i] ?? 0);
  for (const i of items) {
    const b = x.bucketOfGroup.get(i.groupId);
    if (b !== undefined) out[b] = (out[b] ?? 0) + i.portions;
  }
  return out;
}

const fitCode = (fit: 'within' | 'gaps' | 'unverified'): DietWhy =>
  fit === 'within' ? 'fitsSlot' : fit === 'gaps' ? 'components' : 'unverified';

interface Option {
  readonly recipe: PlannerRecipe | null;
  readonly scale: number;
  readonly items: readonly PersonalItem[];
  readonly gaps: readonly Gap[];
  readonly fit: 'within' | 'gaps' | 'unverified' | null;
  readonly dish: Dish;
  /** Uses this option adds (`r:` recipe ids, `f:` food keys). */
  readonly uses: readonly string[];
  /** A food or recipe used beyond `maxUses` this week (explained as `relaxedVariety`). */
  readonly relaxed: boolean;
  /**
   * Only tried once nothing else is left. Recipes over `maxUses` are; the plan's own equivalents
   * never are (they are the plan's fallback, and a short equivalents list forces repeats).
   */
  readonly gated: boolean;
  readonly score: number;
  readonly progress: boolean;
}

/**
 * Plans one person's personal slots for the week (030b, ADR-052) after the shared week is fixed:
 * per date and personal slot, either a known quick recipe tagged for the slot that fits the plan
 * (AC4) or one of the slot's own plan equivalents per exchange; without a plan, a known tagged
 * recipe at the usual portion. Hard and never relaxed: sensitivities, blocked recipes, excluded
 * foods (unknown foods fail closed), count-rule `max` (tag and group, counted with the shared
 * meals they eat), the weekly `smallOk` cap and the plan's maximums. Variety (≤ 2 uses of a food or
 * recipe a week) relaxes when nothing else is left. Uses only this person's data, the shared picks
 * they eat and household data, with a seed of its own, so it never depends on the other member.
 */
export function planPersonal(
  p: PreparedEater,
  input: PlannerInput,
  eaten: readonly EatenMeal[],
  recipes: readonly PlannerRecipe[],
): { readonly meals: readonly PersonalMeal[]; readonly ruleShort: readonly string[] } {
  const x = person(p, input);
  for (const m of eaten) tally(x, eatenDish(x, m));
  const plans = slotPlans(x);
  const uses = new Map<string, number>();
  let rng: RngState = seedRng((input.seed ^ hashString(p.eater.memberId)) >>> 0);
  const draw = () => {
    const [v, next] = nextFloat(rng);
    rng = next;
    return v;
  };
  const used = (k: string) => uses.get(k) ?? 0;
  const household = input.household.equipment;
  // Only this person's own taste: the household mean would carry the other member's ratings (028e).
  const taste = p.eater.affinity ?? {};

  const meals = plans.map((sp, n): PersonalMeal => {
    const tag = PERSONAL_SLOT_TAG[sp.slot];
    /** Deficit pressure for `min` rules this dish moves (030a's `rulePressure`). */
    const pressure = (dish: Dish): number => {
      let best = 0;
      for (const rule of x.countRules) {
        if (rule.min === undefined || contribution(rule, dish) <= 0) continue;
        const have = x.counts.get(periodKey(rule, sp.date)) ?? 0;
        const left = plans.slice(n).filter((o) => rule.per === 'week' || o.date === sp.date).length;
        best = Math.max(best, Math.min(1, Math.max(0, rule.min - have) / Math.max(1, left)));
      }
      return best;
    };

    const options: Option[] = [];
    for (const r of recipes) {
      if (
        !r.known ||
        !r.tags.includes(tag) ||
        r.totalMinutes > L.maxMinutes ||
        !r.equipment.every((e) => household.includes(e)) ||
        hardHit(p, r)
      )
        continue;
      const j = draw();
      let fit: Fit | null = null;
      if (sp.needs) {
        fit = fitOf(x, r, sp.needs);
        if (!fit.ok) continue;
      }
      const scale = fit?.ok ? fit.scale : 1;
      const dish = dishOf(x, sp.date, r, scale, [], false);
      if (overMax(x, dish) || smallOkFull(x, dish)) continue;
      const affinity = taste[r.id] ?? 0;
      const soft = smallOkHit(p, r) || r.tags.some((t) => p.eater.avoidTags.includes(t));
      const kind = fit?.ok
        ? fit.unverified
          ? 'unverified'
          : fit.gaps.length > 0
            ? 'gaps'
            : 'within'
        : null;
      const pr = pressure(dish);
      options.push({
        recipe: r,
        scale,
        items: [],
        gaps: fit?.ok ? fit.gaps : [],
        fit: kind,
        dish,
        uses: [`r:${r.id}`],
        relaxed: used(`r:${r.id}`) >= L.maxUses,
        gated: used(`r:${r.id}`) >= L.maxUses,
        progress: x.countRules.some((c) => c.min !== undefined && contribution(c, dish) > 0),
        score:
          W.fit * (fit?.ok ? fit.score : 1) +
          W.known +
          W.affinity * affinity -
          W.soft * (soft ? 1 : 0) +
          W.rulePressure * pr +
          W.jitter * j,
      });
    }

    let empty: Option | null = null;
    if (sp.def && sp.needs && x.rules) {
      const eq = equivalentsOption(x, sp, uses, draw);
      const pr = pressure(eq.dish);
      const o: Option = {
        ...eq,
        progress: x.countRules.some((c) => c.min !== undefined && contribution(c, eq.dish) > 0),
        score: W.fit * eq.fitScore + W.rulePressure * pr + W.jitter * draw(),
      };
      if (eq.items.length > 0) options.push(o);
      else empty = o;
    }

    let best: Option | undefined;
    for (const relax of [false, true]) {
      if (best) break;
      for (const o of options) {
        if (!relax && o.gated) continue;
        if (!best || o.score > best.score) best = o;
      }
    }

    const base = { key: sp.key, date: sp.date, slot: sp.slot };
    if (!best)
      return {
        ...base,
        recipeId: null,
        scale: 1,
        items: [],
        gaps: empty?.gaps ?? [],
        fit: empty ? (empty.gaps.length > 0 ? 'gaps' : 'within') : null,
        why: [],
        unfilled: 'noEligibleRecipe',
      };
    tally(x, best.dish);
    for (const k of best.uses) uses.set(k, used(k) + 1);
    const why: (DietWhy | SharedWhy)[] = best.relaxed ? ['relaxedVariety'] : [];
    if (best.fit) why.push(fitCode(best.fit));
    if (best.fit && best.progress) why.push('ruleProgress');
    if (best.recipe) {
      why.push('known');
      if ((taste[best.recipe.id] ?? 0) >= Q.favouriteAffinity) why.push('favourite');
    }
    return {
      ...base,
      recipeId: best.recipe?.id ?? null,
      scale: best.scale,
      items: best.items,
      gaps: best.gaps,
      fit: best.fit,
      why: why.slice(0, 3),
    };
  });
  return { meals, ruleShort: ruleShort(x) };
}

/**
 * The slot built from the plan's own equivalents: per exchange, one safe equivalent (unused foods
 * first, then foods without a `smallOk` hit, then a seeded draw, then plan order). An exchange with
 * no safe equivalent, or one a `max` rule or the `smallOk` cap rules out, is left out and shows as a
 * gap. Food keys fall back to `group#index` for unmapped equivalents.
 */
function equivalentsOption(
  x: Person,
  sp: SlotPlan,
  uses: ReadonlyMap<string, number>,
  draw: () => number,
): Omit<Option, 'score' | 'progress'> & { readonly fitScore: number } {
  const items: PersonalItem[] = [];
  const keys: string[] = [];
  let relaxed = false;
  let smallOk = false;
  let unverified = sp.needs?.unmapped ?? false;
  const groups = new Map(x.rules?.groups.map((g) => [g.id, g]) ?? []);
  for (const ex of sp.def?.exchanges ?? []) {
    const group = groups.get(ex.groupId);
    if (!group) continue;
    const ranked = group.equivalents
      .map((e, i) => {
        const key = `f:${e.foodId ?? `${group.id}#${String(i)}`}`;
        const n = (uses.get(key) ?? 0) + keys.filter((k) => k === key).length;
        return { e, i, key, n, so: foodSmallOk(x, e.foodId), j: draw() };
      })
      .filter((c) => c.e.grams > 0 && foodHit(x, c.e.foodId) === null)
      .filter((c) => !c.so || smallOk || x.smallOk + 1 <= x.cap)
      .sort(
        (a, b) =>
          Number(a.n >= L.maxUses) - Number(b.n >= L.maxUses) ||
          Number(a.so) - Number(b.so) ||
          b.j - a.j ||
          a.i - b.i,
      );
    const item = (c: (typeof ranked)[number]): PersonalItem => ({
      groupId: group.id,
      equivalent: c.i,
      foodId: c.e.foodId ?? null,
      portions: ex.portions,
      grams: ex.portions * c.e.grams,
    });
    const pick = ranked.find(
      (c) => !overMax(x, dishOf(x, sp.date, null, 1, [...items, item(c)], smallOk || c.so)),
    );
    if (!pick) continue;
    items.push(item(pick));
    keys.push(pick.key);
    if (pick.n >= L.maxUses) relaxed = true;
    if (pick.so) smallOk = true;
    if (pick.e.foodId === undefined) unverified = true;
  }
  const portions = itemPortions(x, items);
  const at = sp.needs ? scoreAt(portions, sp.needs, 1, unverified) : { gaps: [], score: 0 };
  return {
    recipe: null,
    scale: 1,
    items,
    gaps: at.gaps,
    fit: unverified ? 'unverified' : at.gaps.length > 0 ? 'gaps' : 'within',
    dish: dishOf(x, sp.date, null, 1, items, smallOk),
    uses: keys,
    relaxed,
    gated: false,
    fitScore: at.score,
  };
}

/** Count rules (tag or group) with a `min` this person does not reach, per day or week. */
function ruleShort(x: Person): string[] {
  return x.countRules
    .filter((rule) => {
      if (rule.min === undefined) return false;
      const periods = rule.per === 'week' ? [x.dates[0] ?? ''] : x.dates;
      return periods.some(
        (d) => (x.counts.get(periodKey(rule, d)) ?? 0) < (rule.min ?? 0) - FIT_EPSILON,
      );
    })
    .map((rule) => rule.id);
}

/**
 * Items of a group no bucket covers (free-text or `other` equivalents) above the slot's own band
 * for that group: the bucket check cannot see them, so they are judged per group.
 */
function unbucketedExcess(x: Person, sp: SlotPlan, items: readonly PersonalItem[]): boolean {
  if (!x.rules || !sp.def) return false;
  const pct = effectiveTolerance(x.rules);
  const sum = (list: readonly { groupId: string; portions: number }[], g: string) =>
    list.filter((i) => i.groupId === g).reduce((n, i) => n + i.portions, 0);
  return items.some(
    (i) =>
      x.bucketOfGroup.get(i.groupId) === undefined &&
      sum(items, i.groupId) >
        exchangeBand(sum(sp.def?.exchanges ?? [], i.groupId), pct).hi + FIT_EPSILON,
  );
}

/**
 * The gate for one person's personal meals (030b, CLAUDE.md rule 2), e.g. a patch Claude sends.
 * Servers never gate a write on this alone: any write (shared cells or personal meals) must pass
 * `isWeekValid(checkAll(...))`, because count-rule `max` and the `smallOk` cap span shared and
 * personal meals, so a shared patch can break a cap only visible here.
 * Assumes `validatePlannerInput(input).ok` and a well-formed list (the server validates its shape).
 * Every violation belongs to `memberId` only (personal codes, never shared). Checks: each key is one
 * of the person's slots on that date (`badSlot`, also for duplicates and unknown members); a recipe
 * exists, is tagged for the slot, takes at most `PERSONAL_LIMITS.maxMinutes` and needs only the
 * household's equipment, the scale is on `PORTION_SCALE`, items (at most one per slot
 * exchange) name an equivalent of a group the slot prescribes, with its food, finite portions in
 * (0, 20] (020's bound) and grams equal to portions times the equivalent's grams (`badItem`; no
 * items without a plan); no hard sensitivity, blocked recipe or excluded food; no bucket, and no
 * unbucketed group, above the plan's band, a recipe that fits at no scale or an unverified fit
 * scaled above 1 past the fit's own scale (`excess`);
 * count-rule `max` and the weekly `smallOk` cap, counted with the lunches and dinners of `week` the
 * person eats (`ruleMax`, `smallOkCap`). Gaps and missing slots are not violations.
 */
export function checkPersonal(
  week: { readonly meals: readonly CheckedMeal[] },
  meals: readonly CheckedPersonalMeal[],
  memberId: PersonId,
  input: PlannerInput,
): readonly Violation<PersonalViolationCode>[] {
  return judgePersonal(week, meals, memberId, input).out;
}

/**
 * How far `memberId` is over each count-rule `max` (key: rule id and period), with the totals
 * `checkPersonal` tallies (lunches and dinners they eat plus their judged personal meals; a group
 * counts the plan's portions on a lunch or dinner and the recipe's on a personal meal). Only
 * overages above zero are listed. The weekly `smallOk` cap is not here: one dish adds 1 to it
 * wherever it sits, so the swap gate's `worseFor` already judges its growth exactly. Private to that member:
 * the swap gate compares it before and after a swap of theirs (028b), never shows it.
 */
export function personalOverages(
  week: { readonly meals: readonly CheckedMeal[] },
  meals: readonly CheckedPersonalMeal[],
  memberId: PersonId,
  input: PlannerInput,
): ReadonlyMap<string, number> {
  const { x } = judgePersonal(week, meals, memberId, input);
  const out = new Map<string, number>();
  if (!x) return out;
  for (const rule of x.countRules) {
    if (rule.max === undefined) continue;
    for (const [k, n] of x.counts)
      if (k.startsWith(`${rule.id}\u0000`) && n > rule.max + FIT_EPSILON) out.set(k, n - rule.max);
  }
  return out;
}

function judgePersonal(
  week: { readonly meals: readonly CheckedMeal[] },
  meals: readonly CheckedPersonalMeal[],
  memberId: PersonId,
  input: PlannerInput,
): { readonly out: readonly Violation<PersonalViolationCode>[]; readonly x: Person | null } {
  const p = prepareEaters(input).find((e) => e.eater.memberId === memberId);
  if (!p) return { out: meals.map((m) => ({ code: 'badSlot' as const, key: m.key })), x: null };
  const x = person(p, input);
  const out: Violation<PersonalViolationCode>[] = [];
  const add = (code: PersonalViolationCode, key: string, ruleId?: string) =>
    out.push(ruleId === undefined ? { code, key } : { code, key, ruleId });
  const recipes = new Map(input.recipes.map((r) => [r.id, r]));
  for (const m of week.meals) {
    const r = m.recipeId === null ? undefined : recipes.get(m.recipeId);
    if (r && m.eaters.includes(memberId)) {
      tally(x, eatenDish(x, { date: m.date, meal: m.meal, recipe: r }));
      // 032f: extras count for tag rules and the smallOk cap, as in `checkWeek`.
      // A malformed entry is `checkWeek`'s `badExtra`; it never throws here (fail closed).
      for (const e of Array.isArray(m.extras) ? (m.extras as readonly unknown[]) : []) {
        if (!e || typeof e !== 'object') continue;
        const er = recipes.get((e as PlannedExtra).recipeId);
        if (er) tally(x, eatenDish(x, { date: m.date, meal: m.meal, recipe: er, extra: true }));
      }
    }
  }
  const plans = new Map(slotPlans(x).map((s) => [s.key, s]));
  const groups = new Map(x.rules?.groups.map((g) => [g.id, g]) ?? []);
  const seen = new Set<string>();
  const order = (k: string) => {
    const s = plans.get(k);
    return s ? `${s.date}:${String(SLOT_ORDER.indexOf(s.slot))}` : '';
  };
  const judged: { m: CheckedPersonalMeal; dish: Dish }[] = [];
  for (const m of meals) {
    const sp = plans.get(m.key);
    if (!sp || seen.has(m.key) || sp.date !== m.date || sp.slot !== m.slot) {
      add('badSlot', m.key);
      continue;
    }
    seen.add(m.key);
    const recipe = m.recipeId === null ? null : (recipes.get(m.recipeId) ?? null);
    const badItem =
      (m.recipeId !== null && !recipe?.tags.includes(PERSONAL_SLOT_TAG[sp.slot])) ||
      // planPersonal's hard limits for a personal recipe: quick, and cooked with what we have.
      (recipe !== null &&
        (recipe.totalMinutes > L.maxMinutes ||
          !recipe.equipment.every((e) => input.household.equipment.includes(e)))) ||
      !(PORTION_SCALE as readonly number[]).includes(m.scale) ||
      (!x.rules && m.items.length > 0) ||
      m.items.length > (sp.def?.exchanges.length ?? 0) ||
      m.items.some((i) => {
        if (!Number.isInteger(i.equivalent) || i.equivalent < 0) return true;
        if (!sp.def?.exchanges.some((ex) => ex.groupId === i.groupId)) return true;
        const e = groups.get(i.groupId)?.equivalents[i.equivalent];
        return (
          !e ||
          (e.foodId ?? null) !== i.foodId ||
          !Number.isFinite(i.portions) ||
          i.portions <= 0 ||
          i.portions > PLAN_BOUNDS.portions.max ||
          !Number.isFinite(i.grams) ||
          Math.abs(i.grams - i.portions * e.grams) > FIT_EPSILON
        );
      });
    if (badItem) {
      add('badItem', m.key);
      continue;
    }
    const hit = recipe ? hardHit(p, recipe) : null;
    const itemHit = m.items.map((i) => foodHit(x, i.foodId ?? undefined)).find((h) => h !== null);
    const h = hit ?? itemHit ?? null;
    if (h) add(h, m.key);
    if (sp.needs) {
      const r = recipe ? portionsOf(x, recipe) : null;
      const base = r ? r.portions.map((v) => v * m.scale) : undefined;
      // The scale comes from the patch: a recipe the plan cannot measure (unverified fit) may only
      // be eaten at the fit's own scale or less, never scaled up past what the planner would offer.
      const fit = recipe ? fitOf(x, recipe, sp.needs) : null;
      const badScale =
        fit !== null && (!fit.ok || (fit.unverified && m.scale > 1 && m.scale !== fit.scale));
      if (
        badScale ||
        exceeds(itemPortions(x, m.items, base), sp.needs, 1) ||
        unbucketedExcess(x, sp, m.items)
      )
        add('excess', m.key);
    }
    const so = m.items.some((i) => foodSmallOk(x, i.foodId ?? undefined));
    judged.push({ m, dish: dishOf(x, m.date, recipe, m.scale, m.items, so) });
  }
  judged.sort((a, b) => (order(a.m.key) < order(b.m.key) ? -1 : 1));
  for (const { m, dish } of judged) {
    const rule = overMax(x, dish);
    if (rule) add('ruleMax', m.key, rule.id);
    if (smallOkFull(x, dish)) add('smallOkCap', m.key);
    tally(x, dish);
  }
  return { out, x };
}

/**
 * The full write gate (CLAUDE.md rule 2, ADR-052): `checkWeek` plus `checkPersonal` for every
 * eater (and every member named in `personal`) against their stored personal meals, merged under
 * `personal[memberId]`. Servers gate any write, shared cells included, on `isWeekValid` of this
 * full result, never on one member's projection; when only another member's personal violations
 * block a write (e.g. a shared patch that breaks that member's `smallOk` cap or a `max` rule), the
 * server returns the neutral `othersCell`, never that member's keys or `ruleId`s (ADR-042).
 */
export function checkAll(
  week: { readonly meals: readonly CheckedMeal[] },
  personal: Readonly<Record<PersonId, readonly CheckedPersonalMeal[]>>,
  input: PlannerInput,
): WeekCheck {
  const w = checkWeek(week, input);
  const own = (id: string) => Object.prototype.hasOwnProperty.call(personal, id);
  const out = new Map<PersonId, Violation<PersonalViolationCode>[]>(
    Object.entries(w.personal).map(([id, v]) => [id, [...v]]),
  );
  const ids = new Set([...input.eaters.map((e) => e.memberId), ...Object.keys(personal)]);
  const prepared = new Map(prepareEaters(input).map((e) => [e.eater.memberId, e]));
  for (const id of ids) {
    const stored = own(id) ? personal[id] : undefined;
    const e = prepared.get(id);
    // Fail closed: stored meals that were not passed could hide a broken cap or `max` rule.
    if (stored === undefined && e && slotPlans(person(e, input)).length > 0) {
      out.set(id, [...(out.get(id) ?? []), { code: 'missingPersonal', key: id }]);
      continue;
    }
    const v = checkPersonal(week, stored ?? [], id, input);
    if (v.length > 0) out.set(id, [...(out.get(id) ?? []), ...v]);
  }
  return { shared: w.shared, personal: Object.fromEntries(out) };
}
