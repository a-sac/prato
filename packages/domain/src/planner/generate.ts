import { QUICK_MAX_MINUTES } from '../context/bounds';
import type { PersonId } from '../context/types';
import { daysBetween, type IsoDate } from '../dates';
import type { CountRule } from '../plan-rules/types';
import { hashString, nextFloat, seedRng } from '../random';
import type { PlannerRecipe } from '../recipes/types';
import type { Issue, Result } from '../result';
import { FREEZES_TAG } from '../recipes/types';
import { PLANNER_QUOTAS as Q, PLANNER_WEIGHTS as W, SMALL_OK_WEEKLY_CAP_DEFAULT } from './bounds';
import { mealCells } from './cells';
import { checkWeek } from './check';
import { eligible, fitFor, prepareEaters, smallOkHit, type PreparedEater } from './eligible';
import { acceptsOf, cooksForOf, leftoverPlan, leftoverRoot } from './leftovers';
import { planPersonal } from './personal';
import type { Fit } from './fit';
import {
  SHARED_WHY,
  type DietWhy,
  type FixedRefusalCode,
  type MealCell,
  type PlannedMeal,
  type PlannerInput,
  type RelaxCode,
  type Serving,
  type SharedWhy,
  type WeekPlanDraft,
} from './types';
import { validatePlannerInput, type PlannerIssueCode } from './validate';
import { DEFAULT_PORTION_PREF } from '../servings/bounds';
import { componentAvoid } from '../servings/components';
import { servingsForMeal, type ServingsFailure } from '../servings/serve';
import type { EaterProfile, HouseholdServing, PortionPref } from '../servings/types';

/** A recipe on a cell, fixed or picked. */
interface Placed {
  readonly cell: MealCell;
  /** Position in `mealCells` order (chronological). */
  readonly idx: number;
  readonly recipe: PlannerRecipe;
  readonly leftoverOf: string | null;
  readonly fixed: boolean;
}

interface Option {
  readonly recipe: PlannerRecipe;
  readonly fits: Readonly<Record<PersonId, Fit | null>>;
}

/** What the search places at once: a fresh cook, then the cells it covers as leftovers. */
interface Unit {
  readonly cells: readonly MealCell[];
  readonly opts: readonly Option[];
}

type CountRuleWith<K extends 'min' | 'max'> = CountRule & Readonly<Record<K, number>>;

const tagRules = <K extends 'min' | 'max'>(p: PreparedEater, k: K): CountRuleWith<K>[] =>
  (p.eater.rules?.rules ?? []).filter(
    (r): r is CountRuleWith<K> =>
      r.kind === 'count' && r.subject.type === 'tag' && r[k] !== undefined,
  );

const noCookTime = (c: MealCell): boolean => c.kind !== 'lunchbox' && c.minutes === 0;

const byId = (a: PlannerRecipe, b: PlannerRecipe): number =>
  a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

/** Proteins that may repeat on a day (no dish centred on one animal protein). */
const FREE_PROTEINS: ReadonlySet<string> = new Set(['none', 'legumes']);

/**
 * Relaxation rungs tried per cell, in order. Each rung is first tried with the
 * lower ones still enforced, so reaching `knownRatio` does not also spend
 * `variety` and `novelty` when they are not needed.
 */
const LADDER = [
  { variety: false, novelty: false, knownRatio: false },
  { variety: true, novelty: false, knownRatio: false },
  { variety: true, novelty: true, knownRatio: false },
  { variety: false, novelty: false, knownRatio: true },
  { variety: true, novelty: false, knownRatio: true },
  { variety: true, novelty: true, knownRatio: true },
] as const;

/**
 * The taste that ranks a cook and its leftovers (028e, ADR-110). A unit eaten by one member alone
 * (individual or lunchbox cells) uses that member's own `Eater.affinity`; a unit cooked for a
 * shared cell uses the household mean. Any other mix gets no taste, so neither member's ratings
 * steer the other's single-eater cell.
 */
const tasteOf = (
  unit: readonly MealCell[],
  input: PlannerInput,
  eaters: ReadonlyMap<PersonId, PreparedEater>,
): Readonly<Record<string, number>> => {
  const ids = new Set(unit.flatMap((c) => c.eaters));
  const [only] = [...ids];
  if (ids.size === 1 && only !== undefined && unit.every((c) => c.kind !== 'shared'))
    return eaters.get(only)?.eater.affinity ?? {};
  return unit[0]?.kind === 'shared' ? input.affinity : {};
};

/**
 * Whether two cells have an eater in common. Variety (one protein a day, the repeat gap, the fresh
 * cooks of a recipe) is judged per eater-set: a pick is only held against cells someone eating it
 * also eats, so a member's single-eater cells never depend on the other member's picks, and so on
 * their private ratings or hard prefs (028e, ADR-110).
 */
const shareEater = (a: MealCell, b: MealCell): boolean =>
  a.eaters.some((id) => b.eaters.includes(id));

/**
 * Whether `cell` is eaten by every member of `group` (a cook's eater-set). The known share and
 * `maxNew` are counted per eater-set: over the cells everyone eating the cook also eats, so a
 * member's own picks (and so their private prefs) never count against a shared cell, and the other
 * member's never against mine (028e2, ADR-110).
 */
const covers = (group: readonly PersonId[], cell: MealCell): boolean =>
  group.every((id) => cell.eaters.includes(id));

/** The chronologically previous meal slot: same-day lunch for a dinner, last dinner for a lunch. */
const isPrevSlot = (prev: MealCell, cell: MealCell): boolean =>
  cell.meal === 'dinner'
    ? prev.date === cell.date && prev.meal === 'lunch'
    : prev.meal === 'dinner' && daysBetween(prev.date, cell.date) === 1;

/**
 * `generateWeek` refusal when fixed meals break `checkWeek` rules (030a, ADR-049). **Server-only**:
 * never return it as is. It keeps `checkWeek`'s audience split (ADR-042): `issues` holds the
 * `fixedViolates` paths of shared hits only; `personal[memberId]` holds the paths of that member's
 * personal hits (absent when none). Project it per viewer with `fixedRefusalFor`.
 */
export interface FixedRefusal {
  readonly ok: false;
  readonly error: 'fixedViolates';
  readonly issues: readonly Issue<'fixedViolates'>[];
  readonly personal: Readonly<Record<PersonId, readonly Issue<'fixedViolates'>[]>>;
}

export type GenerateResult = Result<WeekPlanDraft, 'invalid', PlannerIssueCode> | FixedRefusal;

/**
 * A viewer's projection of a `FixedRefusal` (ADR-042): the shared paths plus the viewer's own
 * personal paths. When that is empty and only another member's personal data blocks the call, the
 * viewer gets one path-less `othersCell` (no index, cell or member data).
 */
export function fixedRefusalFor(
  r: FixedRefusal,
  viewer: PersonId,
): readonly Issue<FixedRefusalCode>[] {
  const seen = new Set(r.issues.map((x) => x.path));
  const own = (r.personal[viewer] ?? []).filter((x) => !seen.has(x.path));
  const shown: Issue<FixedRefusalCode>[] = [...r.issues, ...own];
  if (shown.length > 0) return shown;
  const others = Object.entries(r.personal).some(([id, xs]) => id !== viewer && xs.length > 0);
  return others ? [{ code: 'othersCell', path: '' }] : [];
}

/**
 * Generates a week deterministically (030a, ADR-042): validation, fixed meals (each must pass
 * `checkWeek` for its cell, else a server-only `FixedRefusal`), static eligibility per (cell, recipe), then a
 * greedy pass over the open cells: the units cooked for a shared cell first, then the single-eater
 * ones (028e2), most constrained first within each tier. Each cell takes the best-scoring
 * candidate under the hard constraints (never relaxed: `eligible`, tag `max` rules, the weekly
 * `smallOk` cap) plus variety, novelty and the known ratio; when no candidate is left, those three
 * relax in `RELAX_CODES` order, and a cell with none at all stays `noEligibleRecipe`. With
 * `novelty.strict` (027d) novelty never relaxes and new dishes only go to `shared` cells; `maxNew` is
 * counted per eater-set (028e2), so a fixed new dish on a single-eater cell does not count against
 * the shared picks (with no fixed meals the week holds at most `maxNew` new dishes). Relaxation is
 * then reported from the picks alone (so explanations never depend on anyone's private data beyond
 * the pick), and diet details go to `personal` only.
 *
 * Leftovers (032a, ADR-094): `leftoverPlan` groups a fresh cook with the reheated meals it covers,
 * and the search places each group as one unit: options must suit the cook and every reheated cell
 * (`freezes` past the fridge days), and the hard caps count every cell of the unit. A unit with no
 * pick is retried as its cook alone, its other cells queued as fresh singletons. With no candidate
 * cell (nobody accepts leftovers) the output is the same as 030a's.
 */
export function generateWeek(input: PlannerInput): GenerateResult {
  const v = validatePlannerInput(input);
  if (!v.ok) return { ok: false, error: 'invalid', issues: v.errors };

  const cells = mealCells(input.days);
  const fixedByKey = new Map(input.fixed.map((f) => [f.key, f]));
  const probe = checkWeek(
    {
      meals: cells.map((c) => {
        const f = fixedByKey.get(c.key);
        return { ...c, recipeId: f?.recipeId ?? null, leftoverOf: f?.leftoverOf ?? null };
      }),
    },
    input,
  );
  const fixedPaths = (keys: Set<string>): Issue<'fixedViolates'>[] =>
    input.fixed.flatMap((f, i) =>
      keys.has(f.key) ? [{ code: 'fixedViolates' as const, path: `fixed[${String(i)}]` }] : [],
    );
  const sharedIssues = fixedPaths(new Set(probe.shared.map((x) => x.key)));
  const personalIssues: Record<PersonId, Issue<'fixedViolates'>[]> = {};
  for (const [id, xs] of Object.entries(probe.personal)) {
    const hits = fixedPaths(new Set(xs.map((x) => x.key)));
    if (hits.length > 0) personalIssues[id] = hits;
  }
  if (sharedIssues.length > 0 || Object.keys(personalIssues).length > 0)
    return { ok: false, error: 'fixedViolates', issues: sharedIssues, personal: personalIssues };

  const prepared = prepareEaters(input);
  const preparedById = new Map(prepared.map((p) => [p.eater.memberId, p]));
  const recipes = [...input.recipes].sort(byId);
  const recipeById = new Map(recipes.map((r) => [r.id, r]));
  const recentDates = new Map<string, IsoDate[]>();
  for (const r of input.recent)
    recentDates.set(r.recipeId, [...(recentDates.get(r.recipeId) ?? []), r.date]);
  const isRecent = (id: string, date: IsoDate) =>
    (recentDates.get(id) ?? []).some((d) => {
      const n = daysBetween(d, date);
      return n >= 0 && n <= Q.recentDays;
    });

  const placed: Placed[] = [];
  const cellIdx = new Map(cells.map((c, i) => [c.key, i]));
  for (const c of cells) {
    const f = fixedByKey.get(c.key);
    const r = f ? recipeById.get(f.recipeId) : undefined;
    if (f && r)
      placed.push({
        cell: c,
        idx: cellIdx.get(c.key) ?? 0,
        recipe: r,
        leftoverOf: f.leftoverOf ?? null,
        fixed: true,
      });
  }

  const strict = input.novelty.strict === true;
  const { rhythm } = input.household;
  const cellByKey = new Map(cells.map((c) => [c.key, c]));
  // 032e: the days ahead (next week) come after every cell of the week; their cells are only ever
  // leftovers of this week's cooks, never cooked fresh or left unfilled here.
  const aheadCells = mealCells(input.ahead?.days ?? []);
  const aheadKeys = new Set(aheadCells.map((c) => c.key));
  for (const c of aheadCells) cellByKey.set(c.key, c);
  aheadCells.forEach((c, i) => cellIdx.set(c.key, cells.length + i));

  /**
   * Options of a unit (a fresh cook plus the cells it covers, 032a AC3): eligible for the cook as
   * today, and reheated (no time or equipment) on every leftover cell; `freezes` when one of them
   * is past the fridge days. Fits are the cook's, for scoring only.
   */
  const optionsFor = (unit: readonly MealCell[]): Option[] => {
    const [src, ...rest] = unit;
    if (!src) return [];
    const frozen = rest.some((c) => daysBetween(src.date, c.date) > rhythm.fridgeDays);
    const opts: Option[] = [];
    for (const r of recipes) {
      // 027d AC4: under `strict` a new dish only goes to a meal everyone at home shares.
      if (strict && !r.known && unit.some((c) => c.kind !== 'shared')) continue;
      // 032e: a dish eaten next week too is a known one (never a new idea carried across weeks).
      if (!r.known && rest.some((c) => aheadKeys.has(c.key))) continue;
      if (frozen && !r.tags.includes(FREEZES_TAG)) continue;
      const e = eligible(r, src, prepared, input.household);
      if (!e.ok) continue;
      if (rest.every((c) => eligible(r, c, prepared, input.household, { reheat: true }).ok))
        opts.push({ recipe: r, fits: e.fits });
    }
    return opts;
  };

  // 028g (ADR-110): with `stableDraws` nothing about a unit's order, shape or draws depends on how
  // many options it has, so a candidate that is never placed cannot move any other pick.
  const stable = input.stableDraws === true;

  // Leftover groups first (032a AC1/AC2): a group with no option drops its latest leftover. Under
  // `stableDraws` it is never trimmed: a group with no pick splits into singletons in the loop
  // below, the same path as a group whose options all fail.
  const plan = leftoverPlan(
    [...cells, ...aheadCells],
    rhythm,
    acceptsOf(input.eaters),
    new Set(fixedByKey.keys()),
    aheadKeys,
  );
  const units: Unit[] = [];
  const grouped = new Set<string>();
  for (const g of plan.groups) {
    const src = cellByKey.get(g.source);
    if (!src) continue;
    let rest = g.leftovers.flatMap((k) => {
      const c = cellByKey.get(k);
      return c ? [c] : [];
    });
    let opts = optionsFor([src, ...rest]);
    while (!stable && opts.length === 0 && rest.length > 0) {
      rest = rest.slice(0, -1);
      opts = optionsFor([src, ...rest]);
    }
    units.push({ cells: [src, ...rest], opts });
    for (const c of [src, ...rest]) grouped.add(c.key);
  }
  for (const c of cells)
    if (!fixedByKey.has(c.key) && !grouped.has(c.key) && !noCookTime(c))
      units.push({ cells: [c], opts: optionsFor([c]) });

  const fillable = [...cells, ...aheadCells].filter(
    (c) => grouped.has(c.key) || (!aheadKeys.has(c.key) && !noCookTime(c)),
  );
  const targetKnown = (group: readonly PersonId[]) =>
    Math.ceil(Q.knownShare * fillable.filter((c) => covers(group, c)).length);
  const byUnitKey = (a: Unit, b: Unit) => {
    const x = a.cells[0]?.key ?? '';
    const y = b.cells[0]?.key ?? '';
    return x < y ? -1 : x > y ? 1 : 0;
  };
  // Shared tier first (028e2, ADR-110): every unit cooked for a shared cell is placed before any
  // single-eater unit, so a member's own cells (and so their private prefs) never move a shared
  // pick through variety, and through it the other member's own cells. Most constrained first
  // within each tier.
  const tier = (u: Unit) => (u.cells[0]?.kind === 'shared' ? 0 : 1);
  const order = [...units].sort(
    (a, b) =>
      tier(a) - tier(b) ||
      (stable ? byUnitKey(a, b) : a.opts.length - b.opts.length || byUnitKey(a, b)),
  );

  // 032e (ADR-110 shared tier first, ADR-094): a carried leftover on a single-eater cell is that
  // member's own, possibly hidden, meal. The shared tier is placed as if it were absent: its
  // variety, counters and rule pressure never see it, and its cell counts as still open when it
  // would be a unit without the carry. A hard rule it then breaks refuses it after the search (see
  // `hiddenRefusal`), so `generateCarried` drops it and the week is cooked fresh around it.
  const carriedRoots = new Set((input.carryIn ?? []).map((c) => c.key));
  const isHidden = (x: Placed) =>
    x.fixed && x.cell.kind !== 'shared' && x.leftoverOf !== null && carriedRoots.has(x.leftoverOf);
  const hiddenCells = placed.filter(isHidden).map((x) => x.cell);
  const hiddenKeys = new Set(hiddenCells.map((c) => c.key));
  const hiddenOpen: MealCell[] = [];
  if (hiddenCells.length > 0) {
    const absent = leftoverPlan(
      [...cells, ...aheadCells],
      rhythm,
      acceptsOf(input.eaters),
      new Set([...fixedByKey.keys()].filter((k) => !hiddenKeys.has(k))),
      aheadKeys,
    );
    const wouldGroup = new Set(absent.groups.flatMap((g) => [g.source, ...g.leftovers]));
    for (const c of hiddenCells) if (wouldGroup.has(c.key) || !noCookTime(c)) hiddenOpen.push(c);
  }

  const eatersOf = (c: MealCell) =>
    c.eaters.flatMap((id) => {
      const p = preparedById.get(id);
      return p ? [p] : [];
    });
  const eats = (p: PreparedEater, c: MealCell) => c.eaters.includes(p.eater.memberId);
  const inPeriod = (rule: CountRule, a: MealCell, b: MealCell) =>
    rule.per === 'week' || a.date === b.date;

  /**
   * Hard, never relaxed: tag `max` rules and the weekly `smallOk` cap of every eater, counting every
   * cell of the unit (reheated meals are eaten too).
   */
  const hardOk = (
    r: PlannerRecipe,
    unit: readonly MealCell[],
    seen: readonly Placed[],
  ): boolean => {
    for (const p of prepared) {
      const mine = unit.filter((c) => eats(p, c));
      if (mine.length === 0) continue;
      for (const rule of tagRules(p, 'max')) {
        if (!r.tags.includes(rule.subject.id)) continue;
        for (const c of mine) {
          let n = mine.filter((u) => inPeriod(rule, u, c)).length;
          for (const x of seen)
            if (
              eats(p, x.cell) &&
              inPeriod(rule, x.cell, c) &&
              x.recipe.tags.includes(rule.subject.id)
            )
              n += 1;
          if (n > rule.max) return false;
        }
      }
      if (p.smallOk.size > 0 && smallOkHit(p, r)) {
        const cap = p.eater.smallOkWeeklyCap ?? SMALL_OK_WEEKLY_CAP_DEFAULT;
        let n = mine.length;
        for (const x of seen) if (eats(p, x.cell) && smallOkHit(p, x.recipe)) n += 1;
        if (n > cap) return false;
      }
    }
    return true;
  };

  /**
   * One fresh cook (the unit's first cell), judged per eater-set (`shareEater`): the repeat gap and
   * at most `maxFreshCooks` cooks of a recipe per eater, against fresh cooks one of its eaters also
   * eats; one protein per day on every cell of the unit, against cells sharing an eater with it.
   */
  const varietyOk = (
    r: PlannerRecipe,
    unit: readonly MealCell[],
    seen: readonly Placed[],
  ): boolean => {
    const src = unit[0];
    if (!src) return false;
    const cooks = new Map<PersonId, number>();
    for (const x of seen) {
      if (x.leftoverOf === null && x.recipe.id === r.id && shareEater(x.cell, src)) {
        if (Math.abs(daysBetween(x.cell.date, src.date)) < Q.minRepeatGapDays) return false;
        for (const id of src.eaters)
          if (x.cell.eaters.includes(id)) cooks.set(id, (cooks.get(id) ?? 0) + 1);
      }
      if (
        !FREE_PROTEINS.has(r.protein) &&
        x.recipe.protein === r.protein &&
        unit.some((c) => c.date === x.cell.date && shareEater(c, x.cell))
      )
        return false;
    }
    return [...cooks.values()].every((n) => n < Q.maxFreshCooks);
  };

  const knownCount = (group: readonly PersonId[], seen: readonly Placed[]) =>
    seen.filter((x) => x.recipe.known && covers(group, x.cell)).length;
  const newIds = (group: readonly PersonId[], seen: readonly Placed[]) =>
    new Set(seen.filter((x) => !x.recipe.known && covers(group, x.cell)).map((x) => x.recipe.id));
  const place = (cell: MealCell, recipe: PlannerRecipe, leftoverOf: string | null) =>
    placed.push({ cell, idx: cellIdx.get(cell.key) ?? 0, recipe, leftoverOf, fixed: false });

  for (let i = 0; i < order.length; i += 1) {
    const unit = order[i];
    const cell = unit?.cells[0];
    if (!unit || !cell) continue;
    const opts = unit.opts;
    // One stream per unit (its cook's key), so a unit's jitter never depends on how many options
    // other units had or where they fell in the order (028e, ADR-110). Under `stableDraws` (028g
    // sample) each candidate's jitter is its own hash, so it never depends on the unit's options.
    let rng = seedRng(hashString(`${String(input.seed)}:${cell.key}`));
    const jitter = opts.map((o) => {
      if (stable)
        return nextFloat(
          seedRng(hashString(`${String(input.seed)}:${cell.key}:${o.recipe.id}`)),
        )[0];
      const [x, next] = nextFloat(rng);
      rng = next;
      return x;
    });
    // The shared tier never sees carried leftovers on single-eater cells (032e, above).
    const sharedTier = tier(unit) === 0;
    const seen = sharedTier && hiddenCells.length > 0 ? placed.filter((x) => !isHidden(x)) : placed;
    const later = [...order.slice(i).flatMap((u) => u.cells), ...(sharedTier ? hiddenOpen : [])];
    // Per eater-set (028e2): only cells every eater of this cook also eats count.
    const group = cell.eaters;
    const open = (cs: readonly MealCell[]) => cs.filter((c) => covers(group, c)).length;
    const knownOnly =
      knownCount(group, seen) + (open(later) - open(unit.cells)) < targetKnown(group);
    const seenNew = newIds(group, seen);
    const noveltyFull = seenNew.size >= input.novelty.maxNew;
    const mine = eatersOf(cell);
    const taste = tasteOf(unit.cells, input, preparedById);

    const score = (o: Option, j: number): number => {
      const r = o.recipe;
      const fits = Object.values(o.fits).filter((f): f is Fit & { ok: true } => f?.ok === true);
      const fit = fits.length === 0 ? 1 : fits.reduce((s, f) => s + f.score, 0) / fits.length;
      const soft = mine.some(
        (p) => smallOkHit(p, r) || r.tags.some((t) => p.eater.avoidTags.includes(t)),
      );
      const sameProtein =
        r.protein !== 'none' &&
        seen.some(
          (x) =>
            isPrevSlot(x.cell, cell) && shareEater(x.cell, cell) && x.recipe.protein === r.protein,
        );
      let pressure = 0;
      for (const p of mine) {
        for (const rule of tagRules(p, 'min')) {
          if (!r.tags.includes(rule.subject.id)) continue;
          let n = 0;
          for (const x of seen)
            if (
              eats(p, x.cell) &&
              inPeriod(rule, x.cell, cell) &&
              x.recipe.tags.includes(rule.subject.id)
            )
              n += 1;
          const left = later.filter((c) => eats(p, c) && inPeriod(rule, c, cell)).length;
          pressure = Math.max(pressure, Math.min(1, Math.max(0, rule.min - n) / Math.max(1, left)));
        }
      }
      return (
        W.fit * fit +
        W.known * (r.known ? 1 : 0) +
        W.affinity * (taste[r.id] ?? 0) +
        W.notRecent * (isRecent(r.id, cell.date) ? 0 : 1) -
        W.sameProteinPrev * (sameProtein ? 1 : 0) -
        W.soft * (soft ? 1 : 0) +
        W.rulePressure * pressure +
        W.effortEase * (1 - r.totalMinutes / cell.minutes) +
        W.jitter * (jitter[j] ?? 0)
      );
    };

    let best: { o: Option; s: number } | undefined;
    for (const drop of LADDER) {
      if (best) break;
      // 027d AC3: under `strict` `maxNew` is a hard cap, never a rung of the ladder.
      if (strict && drop.novelty) continue;
      opts.forEach((o, j) => {
        const r = o.recipe;
        if (!drop.knownRatio && knownOnly && !r.known) return;
        if (!drop.novelty && noveltyFull && !r.known && !seenNew.has(r.id)) return;
        if (!drop.variety && !varietyOk(r, unit.cells, seen)) return;
        if (!hardOk(r, unit.cells, seen)) return;
        const s = score(o, j);
        if (!best || s > best.s) best = { o, s };
      });
    }
    if (best) {
      place(cell, best.o.recipe, null);
      for (const c of unit.cells.slice(1)) place(c, best.o.recipe, cell.key);
    } else if (unit.cells.length > 1) {
      // AC3: retry the cook alone; its leftover cells are queued as fresh singletons.
      // Shared singletons stay in the shared tier: before the first single-eater unit (028e2).
      order[i] = { cells: [cell], opts: optionsFor([cell]) };
      // A cell ahead is never cooked fresh here (032e): it is simply left out of the week.
      const retry = unit.cells
        .slice(1)
        .filter((c) => !noCookTime(c) && !aheadKeys.has(c.key))
        .map((c): Unit => ({ cells: [c], opts: optionsFor([c]) }));
      const firstSingle = order.findIndex((u, k) => k > i && tier(u) === 1);
      const at = firstSingle === -1 ? order.length : firstSingle;
      order.splice(at, 0, ...retry.filter((u) => tier(u) === 0));
      order.push(...retry.filter((u) => tier(u) === 1));
      i -= 1;
    }
  }

  const draft = draftOf(input, cells, aheadCells, placed, prepared, isRecent, recipes);
  const refusal =
    hiddenCells.length > 0 ? hiddenRefusal(draft, input, placed.filter(isHidden), prepared) : null;
  return refusal ?? { ok: true, value: draft };
}

/**
 * The carried leftovers on single-eater cells (032e) that the shared tier, placed blind to them,
 * pushed past their eater's hard tag `max` rule or weekly `smallOk` cap: a server-only refusal of
 * those fixed meals (their eater's personal paths), so `generateCarried` drops them and generates
 * again. `null` when none breaks a rule.
 */
function hiddenRefusal(
  draft: WeekPlanDraft,
  input: PlannerInput,
  hidden: readonly Placed[],
  prepared: readonly PreparedEater[],
): FixedRefusal | null {
  const check = checkWeek(draft, input);
  const dateOf = new Map([...draft.meals, ...(draft.ahead ?? [])].map((m) => [m.key, m.date]));
  const refused = new Set<string>();
  for (const p of prepared) {
    const id = p.eater.memberId;
    const mine = hidden.filter((x) => x.cell.eaters.includes(id));
    for (const v of check.personal[id] ?? []) {
      if (v.code === 'smallOkCap')
        for (const x of mine) if (smallOkHit(p, x.recipe)) refused.add(x.cell.key);
      if (v.code !== 'ruleMax') continue;
      const rule = tagRules(p, 'max').find((r) => r.id === v.ruleId);
      if (!rule) continue;
      for (const x of mine)
        if (
          x.recipe.tags.includes(rule.subject.id) &&
          (rule.per === 'week' || x.cell.date === dateOf.get(v.key))
        )
          refused.add(x.cell.key);
    }
  }
  if (refused.size === 0) return null;
  const personal: Record<PersonId, Issue<'fixedViolates'>[]> = {};
  input.fixed.forEach((f, i) => {
    const x = hidden.find((h) => h.cell.key === f.key);
    const id = x?.cell.eaters[0];
    if (!refused.has(f.key) || id === undefined) return;
    personal[id] = [
      ...(personal[id] ?? []),
      { code: 'fixedViolates', path: `fixed[${String(i)}]` },
    ];
  });
  return { ok: false, error: 'fixedViolates', issues: [], personal };
}

/** Builds the draft from the picks alone: why codes, relaxation and personal servings. */
function draftOf(
  input: PlannerInput,
  cells: readonly MealCell[],
  aheadCells: readonly MealCell[],
  placedIn: readonly Placed[],
  prepared: readonly PreparedEater[],
  isRecent: (id: string, date: IsoDate) => boolean,
  recipes: readonly PlannerRecipe[],
): WeekPlanDraft {
  const all = [...placedIn].sort((a, b) => a.idx - b.idx);
  const byKey = new Map(all.map((x) => [x.cell.key, x]));
  // 032e: picks on the days ahead are next week's meals; the week's own numbers leave them out.
  const inWeek = new Set(cells.map((c) => c.key));
  const placed = all.filter((x) => inWeek.has(x.cell.key));
  const flags = relaxFlags(all, input.novelty.maxNew, true);
  const preparedById = new Map(prepared.map((p) => [p.eater.memberId, p]));
  const taste = (x: Placed) =>
    tasteOf(
      [x.cell, ...all.filter((o) => o.leftoverOf === x.cell.key).map((o) => o.cell)],
      input,
      preparedById,
    );

  const filled = placed.length;
  const known = placed.filter((x) => x.recipe.known).length;
  const newDistinct = new Set(placed.filter((x) => !x.recipe.known).map((x) => x.recipe.id)).size;
  // Each member's relaxation, judged on the cells they eat alone (028e2, ADR-110): it goes to their
  // own person doc, so the bit a member reads never reflects the other member's own cells.
  const relaxedBy = new Map(
    prepared.map((p) => [
      p.eater.memberId,
      relaxedOf(
        placed.filter((x) => x.cell.eaters.includes(p.eater.memberId)),
        input.novelty.maxNew,
      ),
    ]),
  );
  // The household's codes, judged on the whole week so they match `stats`. Domain-only: the week
  // doc stores `[]` and neutral stats (028e2, `splitDraft`); each member reads only their own
  // `personal[*].relaxed`.
  const relaxed = relaxedOf(placed, input.novelty.maxNew);

  const aheadPlaced = aheadCells.filter((c) => byKey.has(c.key));
  const linked = [...cells, ...aheadPlaced];
  const cooksFor = cooksForOf(
    linked.map((c) => ({ key: c.key, leftoverOf: byKey.get(c.key)?.leftoverOf ?? null })),
  );
  const planned: PlannedMeal[] = linked.map((c, i) => {
    const x = byKey.get(c.key);
    const base = {
      key: c.key,
      date: c.date,
      meal: c.meal,
      kind: c.kind,
      eaters: c.eaters,
      cook: c.cook,
      minutes: c.minutes,
      cooksFor: cooksFor[i] ?? [c.key],
    };
    if (!x)
      return {
        ...base,
        recipeId: null,
        leftoverOf: null,
        why: [],
        unfilled: noCookTime(c) ? 'noCookTime' : 'noEligibleRecipe',
      };
    const relax = flags.get(c.key) ?? [];
    const why: SharedWhy[] = x.fixed
      ? [x.leftoverOf === null ? 'fixed' : 'leftover']
      : x.leftoverOf !== null
        ? [...relax, 'leftover']
        : sharedWhy(x, placed, relax, taste(x), isRecent);
    return { ...base, recipeId: x.recipe.id, leftoverOf: x.leftoverOf, why };
  });
  const meals = planned.slice(0, cells.length);
  const ahead = planned.slice(cells.length);

  // Personal slots come last (030b): the shared picks never depend on them.
  const personal = Object.fromEntries(
    prepared.map((p) => {
      const mine = all.filter((x) => x.cell.eaters.includes(p.eater.memberId));
      const own = planPersonal(
        p,
        input,
        mine
          .filter((x) => inWeek.has(x.cell.key))
          .map((x) => ({ date: x.cell.date, meal: x.cell.meal, recipe: x.recipe })),
        recipes,
      );
      const relaxed = relaxedBy.get(p.eater.memberId) ?? [];
      if (!p.eater.rules)
        return [p.eater.memberId, { servings: [], ruleShort: [], meals: own.meals, relaxed }];
      const minTags = new Set(tagRules(p, 'min').map((r) => r.subject.id));
      const servings: Serving[] = mine.map((x) =>
        servingOf(x.cell.key, x.recipe, fitFor(p, x.recipe, x.cell.date, x.cell.meal), minTags),
      );
      return [p.eater.memberId, { servings, ruleShort: own.ruleShort, meals: own.meals, relaxed }];
    }),
  );

  return {
    start: input.start,
    seed: input.seed,
    meals,
    ...(ahead.length > 0 ? { ahead } : {}),
    relaxed,
    stats: { cells: cells.length, filled, known, newDistinct },
    personal,
  };
}

/**
 * The relaxation codes of some cells (`placed` in chronological order): variety or novelty when a
 * meal among them is flagged (`relaxFlags` on these cells alone), novelty also past `maxNew`
 * distinct new dishes, and the known ratio below `knownShare`.
 */
function relaxedOf(placed: readonly Placed[], maxNew: number): RelaxCode[] {
  const flags = [...relaxFlags(placed, maxNew).values()];
  const known = placed.filter((x) => x.recipe.known).length;
  const newDistinct = new Set(placed.filter((x) => !x.recipe.known).map((x) => x.recipe.id)).size;
  const out: RelaxCode[] = [];
  if (flags.some((f) => f.includes('relaxedVariety'))) out.push('variety');
  if (newDistinct > maxNew || flags.some((f) => f.includes('relaxedNovelty'))) out.push('novelty');
  if (known < Math.ceil(Q.knownShare * placed.length)) out.push('knownRatio');
  return out;
}

/**
 * Which picked (never fixed) meals break variety or novelty, judged on the final picks in
 * chronological order: the later of two conflicting meals sharing an eater (or the picked one, next
 * to a fixed one), the fresh cooks beyond the weekly repeat limit of an eater, and every meal of a
 * new recipe beyond `maxNew` distinct ones among the cells its eaters all eat (`covers`; fixed new
 * recipes count first).
 *
 * `scoped` (the per-cell `why`, 028e2 review): a meal is only flagged for a conflict with cells its
 * whole eater-set eats. A conflict between a shared meal and one member's own meal flags the own
 * meal, never the shared one (whose `why` the other member reads), and fresh cooks are counted per
 * eater-set; a conflict whose only flaggable meal is the wider one stays unflagged. Unscoped (one
 * member's `relaxed` codes, judged on their own cells) the wider meal is flagged instead.
 */
function relaxFlags(
  placed: readonly Placed[],
  maxNew: number,
  scoped = false,
): Map<string, SharedWhy[]> {
  const flags = new Map<string, SharedWhy[]>();
  const flag = (x: Placed, w: SharedWhy) => {
    if (x.fixed) return;
    const list = flags.get(x.cell.key) ?? [];
    if (!list.includes(w)) list.push(w);
    flags.set(x.cell.key, list);
  };
  // Meals of one cook (a dish and its leftovers) never conflict with each other.
  const byKey = new Map(
    placed.map((x) => [x.cell.key, { key: x.cell.key, leftoverOf: x.leftoverOf }]),
  );
  const rootOf = (x: Placed) => {
    const m = byKey.get(x.cell.key);
    return (m && leftoverRoot(m, byKey)?.key) ?? x.cell.key;
  };
  placed.forEach((m, i) => {
    for (let j = 0; j < i; j += 1) {
      const o = placed[j];
      if (!o) continue;
      if (m.leftoverOf !== null && rootOf(m) === rootOf(o)) continue;
      if (!shareEater(m.cell, o.cell)) continue;
      const repeat =
        m.leftoverOf === null &&
        o.leftoverOf === null &&
        m.recipe.id === o.recipe.id &&
        Math.abs(daysBetween(o.cell.date, m.cell.date)) < Q.minRepeatGapDays;
      const protein =
        m.cell.date === o.cell.date &&
        !FREE_PROTEINS.has(m.recipe.protein) &&
        m.recipe.protein === o.recipe.protein;
      if (!repeat && !protein) continue;
      // The later meal, unless some of its eaters do not eat the earlier one (then the earlier).
      const [first, second] = covers(m.cell.eaters, o.cell) ? [m, o] : [o, m];
      if (!first.fixed) flag(first, 'relaxedVariety');
      else if (!scoped || covers(second.cell.eaters, first.cell)) flag(second, 'relaxedVariety');
    }
  });
  const cooks = new Map<string, Placed[]>();
  for (const x of placed)
    if (x.leftoverOf === null) cooks.set(x.recipe.id, [...(cooks.get(x.recipe.id) ?? []), x]);
  // The fresh-cook limit holds per eater: the cooks of a recipe someone eats beyond it. Scoped, per
  // eater-set: the cooks a set's eaters all eat, flagging only that set's own meals.
  const sameSet = (a: MealCell, b: MealCell) =>
    a.eaters.length === b.eaters.length && covers(a.eaters, b);
  for (const list of cooks.values())
    if (scoped)
      for (const x of list) {
        if (x.fixed) continue;
        const group = list.filter((y) => covers(x.cell.eaters, y.cell));
        const own = group.filter((y) => sameSet(y.cell, x.cell));
        // The latest `extra` non-fixed meals of the set are the flagged ones.
        const extra = group.length - Q.maxFreshCooks;
        const latest = own
          .filter((y) => !y.fixed)
          .reverse()
          .slice(0, Math.max(0, extra));
        if (latest.includes(x)) flag(x, 'relaxedVariety');
      }
    else
      for (const id of new Set(list.flatMap((x) => x.cell.eaters))) {
        const mine = list.filter((x) => x.cell.eaters.includes(id));
        let extra = mine.length - Q.maxFreshCooks;
        for (const x of [...mine].reverse()) {
          if (extra <= 0) break;
          if (!x.fixed) {
            flag(x, 'relaxedVariety');
            extra -= 1;
          }
        }
      }
  // `maxNew` per eater-set (028e2): the new dishes allowed among the cells a meal's eaters all eat.
  const allowedFor = (group: readonly PersonId[]): ReadonlySet<string> => {
    const mine = placed.filter((x) => covers(group, x.cell));
    const allowed = new Set<string>();
    for (const x of mine) if (x.fixed && !x.recipe.known) allowed.add(x.recipe.id);
    for (const x of mine)
      if (!x.recipe.known && !allowed.has(x.recipe.id) && allowed.size < maxNew)
        allowed.add(x.recipe.id);
    return allowed;
  };
  for (const x of placed)
    if (!x.recipe.known && !allowedFor(x.cell.eaters).has(x.recipe.id)) flag(x, 'relaxedNovelty');
  return flags;
}

/** Relaxation codes first, then the strongest positive shared reasons; at most three. */
function sharedWhy(
  x: Placed,
  placed: readonly Placed[],
  relax: readonly SharedWhy[],
  taste: Readonly<Record<string, number>>,
  isRecent: (id: string, date: IsoDate) => boolean,
): SharedWhy[] {
  const r = x.recipe;
  const affinity = taste[r.id] ?? 0;
  // Only meals its whole eater-set eats (028e2 review): a shared `why` never reflects a member's own.
  const prev = placed.filter((o) => isPrevSlot(o.cell, x.cell) && covers(x.cell.eaters, o.cell));
  const terms: [SharedWhy, number][] = [
    [r.known ? 'known' : 'new', W.known],
    ['favourite', affinity >= Q.favouriteAffinity ? W.affinity * affinity : 0],
    [
      r.totalMinutes <= QUICK_MAX_MINUTES ? 'quick' : 'fitsTime',
      W.effortEase * (1 - r.totalMinutes / x.cell.minutes),
    ],
    ['notRecent', isRecent(r.id, x.cell.date) ? 0 : W.notRecent],
    [
      'variety',
      prev.length > 0 && prev.every((o) => o.recipe.protein !== r.protein) ? W.sameProteinPrev : 0,
    ],
    ['packable', x.cell.kind === 'lunchbox' ? W.known : 0],
  ];
  const positive = terms
    .filter(([, s]) => s > 0)
    .sort(([a, s], [b, t]) => t - s || SHARED_WHY.indexOf(a) - SHARED_WHY.indexOf(b))
    .map(([w]) => w);
  return [...relax, ...positive].slice(0, 3);
}

/** The 031 seam for one eater on one meal: private, never shown to the other member. */
function servingOf(
  key: string,
  recipe: PlannerRecipe,
  fit: Fit | null,
  minTags: ReadonlySet<string>,
): Serving {
  const progress: DietWhy[] = recipe.tags.some((t) => minTags.has(t)) ? ['ruleProgress'] : [];
  if (!fit?.ok) return { key, scale: 1, gaps: [], fit: 'noSlot', why: ['noSlot', ...progress] };
  const kind = fit.unverified ? 'unverified' : fit.gaps.length > 0 ? 'gaps' : 'within';
  const why: DietWhy =
    kind === 'unverified' ? 'unverified' : kind === 'gaps' ? 'components' : 'fitsSlot';
  return { key, scale: fit.scale, gaps: fit.gaps, fit: kind, why: [why, ...progress] };
}

/**
 * One eater's private `Serving` for `recipe` on a cell, as `generateWeek` computes it (033d swap).
 * `p` must be the eater's entry of one `prepareEaters` call for the same input.
 */
export function cellServing(
  p: PreparedEater,
  recipe: PlannerRecipe,
  cell: Pick<MealCell, 'key' | 'date' | 'meal'>,
): Serving {
  const minTags = new Set(tagRules(p, 'min').map((r) => r.subject.id));
  return servingOf(cell.key, recipe, fitFor(p, recipe, cell.date, cell.meal), minTags);
}

/**
 * The household servings of one filled cell (031): an eater with plan rules and a private `Serving`
 * for the cell (`servingOf`) gets a plan profile, anyone else their usual portion (031b, default
 * `DEFAULT_PORTION_PREF`). The one place generation and a swap (033d) size a cell.
 */
export function householdServingsFor(
  cell: Pick<PlannedMeal, 'key' | 'meal' | 'eaters' | 'recipeId'>,
  recipe: PlannerRecipe | null,
  servingOf: (memberId: PersonId) => Serving | undefined,
  prefs: Readonly<Record<PersonId, PortionPref>>,
  input: Pick<PlannerInput, 'eaters' | 'categoryOfFood' | 'containsOfFood'>,
): { readonly ok: true; readonly value: HouseholdServing[] } | ServingsFailure {
  const profiles = cell.eaters.map((memberId): EaterProfile => {
    const e = input.eaters.find((x) => x.memberId === memberId);
    const serving = servingOf(memberId);
    if (e?.rules && serving)
      return {
        kind: 'plan',
        memberId,
        rules: e.rules,
        dayType: 'rest',
        avoid: componentAvoid(e.rules, e, input.containsOfFood),
        serving,
      };
    const pref = Object.prototype.hasOwnProperty.call(prefs, memberId)
      ? prefs[memberId]
      : undefined;
    return { kind: 'noPlan', memberId, pref: pref ?? DEFAULT_PORTION_PREF };
  });
  const served = servingsForMeal(cell, recipe, profiles, input.categoryOfFood);
  return served.ok ? { ok: true, value: served.value.map((s) => s.household) } : served;
}

/** 030a's positive shared reasons a lone pick still earns: known or new, quick (033d swap). */
export function swapWhy(recipe: PlannerRecipe): SharedWhy[] {
  return [
    recipe.known ? 'known' : 'new',
    ...(recipe.totalMinutes <= QUICK_MAX_MINUTES ? (['quick'] as const) : []),
  ];
}
