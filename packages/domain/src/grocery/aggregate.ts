import { normaliseName } from '../foods/normalise';
import { INGREDIENT_UNITS, type IngredientUnit } from '../recipes/types';
import { aisleIndex, type Aisle } from './aisles';
import { buyUnitOf, convertAmount, itemKeyOf, targetFood, toBuyUnit } from './convert';
import { buyRound, choosePacks, packTotal } from './packs';
import type {
  CheckLine,
  Demand,
  GroceryFoods,
  ItemKey,
  OnHand,
  ShoppingLine,
  ShoppingList,
} from './types';

const EPS = 1e-9;

interface Acc {
  readonly item: ItemKey;
  foodId?: string;
  food?: ReturnType<typeof targetFood>;
  readonly names: string[];
  readonly uses: Set<string>;
  readonly amounts: Map<IngredientUnit, number[]>;
}

const finitePositive = (n: unknown): n is number =>
  typeof n === 'number' && Number.isFinite(n) && n > 0;

export const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The list order of check lines: aisle, normalised name, item key. */
export const compareRefs = (a: CheckLine, b: CheckLine): number =>
  aisleIndex(a.aisle) - aisleIndex(b.aisle) ||
  cmp(normaliseName(a.name), normaliseName(b.name)) ||
  cmp(a.item, b.item);

/** The list order of shopping lines: as `compareRefs`, then unit. */
export const compareLines = (a: ShoppingLine, b: ShoppingLine): number =>
  compareRefs(a, b) || INGREDIENT_UNITS.indexOf(a.unit) - INGREDIENT_UNITS.indexOf(b.unit);

/** Sum in ascending order so the result does not depend on the order of the demand. */
function sum(xs: readonly number[]): number {
  return [...xs].sort((a, b) => a - b).reduce((s, x) => s + x, 0);
}

/**
 * One shopping list from anonymous demand (AC8). Deterministic and total; input is not mutated.
 * Names: the catalog name, else the smallest ingredient text (stable under reordering), else the food id.
 */
export function aggregateDemand(
  demand: readonly Demand[],
  foods: GroceryFoods,
  onHand: OnHand = new Map(),
): ShoppingList {
  const items = new Map<ItemKey, Acc>();
  const quantified = new Set<ItemKey>();
  const unconverted = new Set<ItemKey>();

  for (const d of demand) {
    const valid = finitePositive(d.qty);
    const c = valid ? toBuyUnit({ ...d, qty: d.qty }, foods) : undefined;
    const item = c?.item ?? itemKeyOf(d, foods);
    let acc = items.get(item);
    if (!acc) {
      acc = { item, names: [], uses: new Set(), amounts: new Map() };
      if (item.startsWith('food:')) {
        acc.foodId = item.slice(5);
        acc.food = foods.get(acc.foodId);
      }
      items.set(item, acc);
    }
    if (d.name !== undefined && d.name.trim() !== '') acc.names.push(d.name.trim());
    if (d.use !== undefined) acc.uses.add(d.use);
    if (!c) continue; // q.b. or invalid: fail-visible, handled below
    if (c.failed) {
      // buyAs conversion failed: never counted; the item is checked by hand, or its line is flagged.
      unconverted.add(item);
      continue;
    }
    quantified.add(item);
    const list = acc.amounts.get(c.unit) ?? [];
    list.push(c.qty);
    acc.amounts.set(c.unit, list);
  }

  const lines: ShoppingLine[] = [];
  const toCheck: CheckLine[] = [];
  const atHome: CheckLine[] = [];

  for (const acc of items.values()) {
    const food = acc.food;
    const name = food?.name ?? [...acc.names].sort(cmp)[0] ?? acc.foodId ?? '';
    const aisle: Aisle = food?.aisle ?? 'other';
    const uses = [...acc.uses].sort(cmp);
    const ref: CheckLine = {
      item: acc.item,
      ...(acc.foodId !== undefined ? { foodId: acc.foodId } : {}),
      name,
      aisle,
      uses,
    };
    const have = onHand.get(acc.item);
    if (have === 'enough') {
      atHome.push(ref);
      continue;
    }
    if (!quantified.has(acc.item)) {
      toCheck.push(ref);
      continue;
    }
    const buyUnit = food ? buyUnitOf(food) : undefined;
    // Which line the on-hand amount applies to, and in which unit.
    let haveIn: { unit: IngredientUnit; qty: number } | null = null;
    if (have && finitePositive(have.qty)) {
      const units = [...acc.amounts.keys()];
      const candidates = [
        ...(buyUnit && units.includes(buyUnit) ? [buyUnit] : []),
        ...(units.includes(have.unit) ? [have.unit] : []),
        ...INGREDIENT_UNITS.filter((u) => units.includes(u)),
      ];
      for (const target of new Set(candidates)) {
        const q = convertAmount(have.qty, have.unit, target, food?.densityGPerMl, food?.gramsEach);
        if (q !== null && finitePositive(q)) {
          haveIn = { unit: target, qty: q };
          break;
        }
      }
    }
    const itemLines: ShoppingLine[] = [];
    for (const [unit, xs] of acc.amounts) {
      const total = sum(xs);
      const covered = haveIn?.unit === unit ? Math.min(haveIn.qty, total) : 0;
      let need = total - covered;
      if (need <= EPS) need = 0;
      if (need === 0 && covered > 0) continue;
      const packs =
        food?.packs && unit === buyUnit && food.packs.length > 0
          ? choosePacks(need, food.packs)
          : [];
      const buy = packs.length > 0 ? packTotal(packs) : buyRound(need, unit);
      itemLines.push({
        item: acc.item,
        ...(acc.foodId !== undefined ? { foodId: acc.foodId } : {}),
        name,
        aisle,
        unit,
        need,
        covered,
        packs,
        buy,
        surplus: buy - need,
        cookedWeight: food?.cookedWeight === true,
        uses,
        ...(unconverted.has(acc.item) ? { unconverted: true } : {}),
      });
    }
    if (itemLines.length === 0) atHome.push(ref);
    else lines.push(...itemLines);
  }

  lines.sort(compareLines);
  toCheck.sort(compareRefs);
  atHome.sort(compareRefs);
  return { lines, toCheck, atHome };
}
