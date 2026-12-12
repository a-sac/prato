import { daysBetween, localIsoDate, type IsoDate } from '../dates';
import { normaliseName } from '../foods/normalise';
import type { IngredientUnit } from '../recipes/types';
import { aggregateDemand, cmp } from './aggregate';
import { aisleIndex, type Aisle } from './aisles';
import { itemKeyOf } from './convert';
import { weekDemand, type WeekDemandInput } from './demand';
import { withProductAisles, type Product, type ProductIndex } from './products';
import { recurringDemand } from './recurring';
import type { Demand, GroceryFoods, ItemKey, PackCount } from './types';

export const ORIGINS = ['meal', 'recurring', 'manual'] as const;
export type Origin = (typeof ORIGINS)[number];

export const LIST_BOUNDS = {
  opsMax: 100,
  manualMax: 300,
  /** Hard cap on stored manual rows (tombstones and expired cart items included). */
  manualRowsMax: 600,
  opMaxAgeDays: 7,
  cartDays: 3,
  purgeDays: 30,
  usesMax: 50,
} as const;

const DAY_MS = 86_400_000;
const LISBON = 'Europe/Lisbon';

/**
 * One row of the shared list. `start: null` is a manual item (shown in both weeks).
 * `checked`, `atHome` and `removed` are last-write-wins registers: the flag plus the client time
 * (epoch ms, 0 = never written) of the write that set it.
 */
export interface ListItem {
  readonly id: string;
  readonly start: IsoDate | null;
  readonly key: ItemKey;
  readonly name: string;
  readonly aisle: Aisle;
  readonly unit: IngredientUnit;
  /** The rounded `buy`, never `need`. `null` for q.b. lines and manual items. */
  readonly qty: number | null;
  readonly packs: readonly PackCount[];
  readonly cooked: boolean;
  readonly check: boolean;
  readonly origins: readonly Origin[];
  /** Recipe ids of shared meals only. */
  readonly uses: readonly string[];
  readonly checked: boolean;
  readonly checkedAt: number;
  readonly atHome: boolean;
  readonly atHomeAt: number;
  readonly removed: boolean;
  readonly removedAt: number;
}

export type ListOp =
  | { readonly op: 'add'; readonly id: string; readonly key: ItemKey; readonly at: number }
  | {
      readonly op: 'check' | 'atHome' | 'remove';
      readonly id: string;
      readonly value: boolean;
      readonly at: number;
    };

/** What the server's product index says about a key (name, aisle and unit of a manual add). */
export type ListProduct = Pick<Product, 'name' | 'aisle' | 'unit'>;

export interface ApplyOptions {
  readonly now: number;
  readonly product: (key: ItemKey) => ListProduct | undefined;
}

export interface ApplyResult {
  readonly items: readonly ListItem[];
  readonly applied: number;
  readonly ignored: number;
}

function isOpenManual(i: ListItem, today: IsoDate): boolean {
  return i.start === null && !i.removed && !cartExpired(i, today);
}

/** `(at, value)` strictly greater than the stored pair, with `true > false` on equal times. */
export function lwwWins(
  next: { readonly at: number; readonly value: boolean },
  stored: { readonly at: number; readonly value: boolean },
): boolean {
  if (next.at !== stored.at) return next.at > stored.at;
  return next.value && !stored.value;
}

const KEY_RE = /^(food|name):./;

/** Defensive shape check: the ops may come straight from a request body. */
function sane(op: ListOp): boolean {
  const o = op as unknown as Record<string, unknown> | null;
  if (typeof o !== 'object' || o === null) return false;
  if (typeof o.id !== 'string' || o.id === '') return false;
  if (typeof o.at !== 'number' || !Number.isFinite(o.at)) return false;
  if (o.op === 'add') return typeof o.key === 'string' && KEY_RE.test(o.key);
  if (o.op === 'check' || o.op === 'atHome' || o.op === 'remove')
    return typeof o.value === 'boolean';
  return false;
}

/**
 * Applies ops to the list (ADR-091). Total and deterministic: the result of one batch does not
 * depend on the order or duplication of its ops. Adds go first, in `(at, id)` order; the register
 * ops are pure per-field last-write-wins, so any split into batches converges. Items are never
 * deleted: a removed item stays as a tombstone. `ignored` counts ops that were rejected (bad shape,
 * past the batch cap, too old, unknown id, refused add) or lost to a different value; replays and
 * ops equal to the current state are not counted.
 */
export function applyListOps(
  items: readonly ListItem[],
  ops: readonly ListOp[],
  opts: ApplyOptions,
): ApplyResult {
  const state = new Map(items.map((i) => [i.id, i]));
  const horizon = opts.now - LIST_BOUNDS.opMaxAgeDays * DAY_MS;
  const today = localIsoDate(opts.now, LISBON);
  let applied = 0;
  let ignored = Math.max(0, ops.length - LIST_BOUNDS.opsMax);

  const capped = ops.slice(0, LIST_BOUNDS.opsMax).filter(sane);
  const live = capped
    .map((o): ListOp => ({ ...o, at: Math.min(o.at, opts.now) }))
    .filter((o) => o.at >= horizon);
  ignored += Math.min(ops.length, LIST_BOUNDS.opsMax) - live.length;

  const adds = live
    .filter((o): o is Extract<ListOp, { op: 'add' }> => o.op === 'add')
    .sort((a, b) => a.at - b.at || cmp(a.id, b.id) || cmp(a.key, b.key));
  for (const a of adds) {
    if (state.has(a.id)) continue; // a replay of an applied add: harmless, not ignored
    // Expired cart items are hidden from the user, so they must not block adds or count to the cap.
    const manualRows = [...state.values()].filter((i) => i.start === null);
    const open = manualRows.filter((i) => isOpenManual(i, today));
    const p = opts.product(a.key);
    if (
      manualRows.length >= LIST_BOUNDS.manualRowsMax ||
      open.length >= LIST_BOUNDS.manualMax ||
      open.some((i) => i.key === a.key) ||
      !p
    ) {
      ignored += 1;
      continue;
    }
    state.set(a.id, {
      id: a.id,
      start: null,
      key: a.key,
      name: p.name,
      aisle: p.aisle,
      unit: p.unit,
      qty: null,
      packs: [],
      cooked: false,
      check: false,
      origins: ['manual'],
      uses: [],
      checked: false,
      checkedAt: 0,
      atHome: false,
      atHomeAt: 0,
      removed: false,
      removedAt: 0,
    });
    applied += 1;
  }

  const regs = live
    .filter((o): o is Exclude<ListOp, { op: 'add' }> => o.op !== 'add')
    .sort((a, b) => a.at - b.at || cmp(a.id, b.id) || cmp(a.op, b.op) || +a.value - +b.value);
  for (const o of regs) {
    const cur = state.get(o.id);
    if (!cur) {
      ignored += 1;
      continue;
    }
    const [flag, at] =
      o.op === 'check'
        ? (['checked', 'checkedAt'] as const)
        : o.op === 'atHome'
          ? (['atHome', 'atHomeAt'] as const)
          : (['removed', 'removedAt'] as const);
    if (!lwwWins({ at: o.at, value: o.value }, { at: cur[at], value: cur[flag] })) {
      // Losing with the value the register already holds is a harmless no-op, not a rejection.
      if (o.value !== cur[flag]) ignored += 1;
      continue;
    }
    const next = { ...cur, [flag]: o.value, [at]: o.at };
    state.set(o.id, next);
    applied += 1;
  }

  return { items: [...state.values()], applied, ignored };
}

/** Which origins each item key has: `meal` from the week's meals, `recurring` from the schedule. */
export function originsOf(
  meal: readonly Demand[],
  recurring: readonly Demand[],
  foods: GroceryFoods,
): Map<ItemKey, readonly Origin[]> {
  const meals = new Set(meal.map((d) => itemKeyOf(d, foods)));
  const recs = new Set(recurring.map((d) => itemKeyOf(d, foods)));
  const out = new Map<ItemKey, readonly Origin[]>();
  for (const k of new Set([...meals, ...recs]))
    out.set(k, [
      ...(meals.has(k) ? (['meal'] as const) : []),
      ...(recs.has(k) ? (['recurring'] as const) : []),
    ]);
  return out;
}

/** A generated line before it has an id or registers. */
export interface GeneratedLine {
  readonly key: ItemKey;
  readonly name: string;
  readonly aisle: Aisle;
  readonly unit: IngredientUnit;
  readonly qty: number | null;
  readonly packs: readonly PackCount[];
  readonly cooked: boolean;
  readonly check: boolean;
  readonly origins: readonly Origin[];
  readonly uses: readonly string[];
}

export interface BuildWeekListInput {
  /** The stored week as demand inputs, or `null`: then only recurring items make the list. */
  readonly week: Omit<WeekDemandInput, 'from'> | null;
  readonly index: ProductIndex;
  readonly foods: GroceryFoods;
  /** Today, injected: `max(today, start)` is what `weekDemand` reads. */
  readonly from: IsoDate;
  readonly start: IsoDate;
}

const lineOrder = (a: GeneratedLine, b: GeneratedLine): number =>
  aisleIndex(a.aisle) - aisleIndex(b.aisle) ||
  cmp(normaliseName(a.name), normaliseName(b.name)) ||
  cmp(a.key, b.key) ||
  cmp(a.unit, b.unit);

/**
 * The generated lines of one week: meal demand (040b) plus recurring demand (041a), aggregated with
 * nothing on hand and with product aisles. Anonymous: nothing of a member reaches the lines.
 */
export function buildWeekList(input: BuildWeekListInput): {
  lines: GeneratedLine[];
  missingRecipes: number;
} {
  const from = input.from > input.start ? input.from : input.start;
  const wd = input.week ? weekDemand({ ...input.week, from }) : { demand: [], missingRecipes: 0 };
  const rec = recurringDemand(input.index, input.start);
  const origins = originsOf(wd.demand, rec, input.foods);
  const list = withProductAisles(
    aggregateDemand([...wd.demand, ...rec], input.foods, new Map()),
    input.index,
  );
  const originOf = (k: ItemKey): readonly Origin[] => origins.get(k) ?? [];
  const lines: GeneratedLine[] = [
    ...list.lines.map((l) => ({
      key: l.item,
      name: l.name,
      aisle: l.aisle,
      unit: l.unit,
      qty: l.buy,
      packs: l.packs,
      cooked: l.cookedWeight,
      check: false,
      origins: originOf(l.item),
      uses: originOf(l.item).includes('meal') ? l.uses.slice(0, LIST_BOUNDS.usesMax) : [],
    })),
    ...list.toCheck.map((l) => ({
      key: l.item,
      name: l.name,
      aisle: l.aisle,
      unit: input.index.products.get(l.item)?.unit ?? ('unit' as const),
      qty: null,
      packs: [],
      cooked: false,
      check: true,
      origins: originOf(l.item),
      uses: originOf(l.item).includes('meal') ? l.uses.slice(0, LIST_BOUNDS.usesMax) : [],
    })),
  ];
  lines.sort(lineOrder);
  return { lines, missingRecipes: wd.missingRecipes };
}

export interface MergeOptions {
  readonly now: number;
  readonly start: IsoDate;
  readonly newId: () => string;
}

const qtyGrew = (old: number | null, next: number | null): boolean =>
  next !== null && (old === null || next > old);

/**
 * Merges freshly generated lines into the week's existing generated items by `(key, unit)`.
 * Kept lines keep id, `atHome` and `removed`; `checked` only if the quantity did not grow.
 * Unchecked lines no longer needed are dropped; checked ones stay (unless removed).
 * Manual items (`start: null`) and items of other weeks are returned untouched.
 */
export function mergeGenerated(
  old: readonly ListItem[],
  lines: readonly GeneratedLine[],
  opts: MergeOptions,
): ListItem[] {
  const manual = old.filter((i) => i.start === null);
  const mine = old.filter((i) => i.start === opts.start);
  const others = old.filter((i) => i.start !== null && i.start !== opts.start);
  const byKey = new Map(mine.map((i) => [`${i.key}|${i.unit}`, i]));
  const used = new Set<string>();
  const out: ListItem[] = [];

  for (const l of lines) {
    const k = `${l.key}|${l.unit}`;
    if (used.has(k)) continue;
    used.add(k);
    const prev = byKey.get(k);
    const fresh = {
      key: l.key,
      name: l.name,
      aisle: l.aisle,
      unit: l.unit,
      qty: l.qty,
      packs: l.packs,
      cooked: l.cooked,
      check: l.check,
      origins: l.origins,
      uses: l.uses,
    };
    if (!prev) {
      out.push({
        id: opts.newId(),
        start: opts.start,
        ...fresh,
        checked: false,
        checkedAt: 0,
        atHome: false,
        atHomeAt: 0,
        removed: false,
        removedAt: 0,
      });
      continue;
    }
    const reset = prev.checked && qtyGrew(prev.qty, l.qty);
    out.push({
      ...prev,
      ...fresh,
      ...(reset ? { checked: false, checkedAt: opts.now } : {}),
    });
  }
  for (const prev of mine)
    if (!used.has(`${prev.key}|${prev.unit}`) && prev.checked && !prev.removed) out.push(prev);

  return [...manual, ...others, ...out];
}

export interface ListSections {
  readonly aisles: readonly { readonly aisle: Aisle; readonly items: readonly ListItem[] }[];
  readonly toCheck: readonly ListItem[];
  readonly cart: readonly ListItem[];
  readonly atHome: readonly ListItem[];
}

const itemOrder = (a: ListItem, b: ListItem): number =>
  aisleIndex(a.aisle) - aisleIndex(b.aisle) ||
  cmp(normaliseName(a.name), normaliseName(b.name)) ||
  cmp(a.key, b.key) ||
  cmp(a.unit, b.unit) ||
  cmp(a.id, b.id);

/** Whether a manual item checked long ago has left the cart (not shown, soon purged). */
export function cartExpired(i: ListItem, today: IsoDate): boolean {
  return (
    i.start === null &&
    i.checked &&
    daysBetween(localIsoDate(i.checkedAt, LISBON), today) >= LIST_BOUNDS.cartDays
  );
}

/**
 * The visible items of one week in exactly one section each: removed ones are hidden; "at home"
 * wins over the cart, the cart over "check at home", which wins over the aisles.
 */
export function listSections(
  items: readonly ListItem[],
  start: IsoDate,
  today: IsoDate,
): ListSections {
  const shown = items
    .filter((i) => !i.removed && (i.start === null || i.start === start) && !cartExpired(i, today))
    .sort(itemOrder);
  const aisleMap = new Map<Aisle, ListItem[]>();
  const toCheck: ListItem[] = [];
  const cart: ListItem[] = [];
  const atHome: ListItem[] = [];
  for (const i of shown) {
    if (i.atHome) atHome.push(i);
    else if (i.checked) cart.push(i);
    else if (i.check) toCheck.push(i);
    else aisleMap.set(i.aisle, [...(aisleMap.get(i.aisle) ?? []), i]);
  }
  const aisles = [...aisleMap.entries()]
    .sort((a, b) => aisleIndex(a[0]) - aisleIndex(b[0]))
    .map(([aisle, list]) => ({ aisle, items: list }));
  return { aisles, toCheck, cart, atHome };
}

export interface WeekSummary {
  readonly start: IsoDate;
  readonly status: 'none' | 'proposta' | 'aprovada';
  readonly list: object | null;
}

/** The week the screen opens on: next week if it has a list or is approved, else this week. */
export function defaultListWeek(weeks: readonly [WeekSummary, WeekSummary]): IsoDate {
  const [thisWeek, next] = weeks;
  return next.list !== null || next.status === 'aprovada' ? next.start : thisWeek.start;
}
