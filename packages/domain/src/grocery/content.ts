import { INGREDIENT_UNITS } from '../recipes/types';
import { RECIPE_BOUNDS } from '../recipes/bounds';
import type { CatalogEntry, FoodIssue } from '../foods/types';
import { AISLES, type Aisle } from './aisles';
import { GROCERY_BOUNDS } from './bounds';
import type { GroceryFood, GroceryFoods } from './types';

export type GroceryIssueCode =
  | 'badShape'
  | 'unknownKey'
  | 'missingFood'
  | 'unknownFood'
  | 'badAisle'
  | 'badUnit'
  | 'badPack'
  | 'badFactor'
  | 'buyAsChain'
  | 'badGramsEach'
  | 'unitNeedsGramsEach';

/** One line of `content/foods/grocery.json`. */
export interface GroceryContentEntry {
  readonly aisle: Aisle;
  readonly buyUnit?: GroceryFood['buyUnit'];
  readonly gramsEach?: number;
  readonly packs?: readonly number[];
  readonly buyAs?: { readonly foodId: string; readonly factor: number };
  readonly cookedWeight?: boolean;
}

export type GroceryContent = Readonly<Record<string, GroceryContentEntry>>;

const KEYS = ['aisle', 'buyUnit', 'gramsEach', 'packs', 'buyAs', 'cookedWeight'];

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const has = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

/**
 * Total check of the grocery reference against the catalog: every catalog id has a line, every
 * line is well formed, and `buyAs` points at a catalog food that is not itself cooked-as-something.
 */
export function validateGroceryContent(
  content: unknown,
  catalog: readonly Pick<CatalogEntry, 'id'>[],
): { readonly ok: boolean; readonly errors: readonly FoodIssue<GroceryIssueCode>[] } {
  const errors: FoodIssue<GroceryIssueCode>[] = [];
  const add = (code: GroceryIssueCode, path: string): void => {
    errors.push({ code, path });
  };
  if (!isObj(content)) return { ok: false, errors: [{ code: 'badShape', path: '' }] };
  const ids = new Set(catalog.map((c) => c.id));
  const entries = Object.entries(content);
  const present = new Set(entries.map(([k]) => k));
  for (const c of catalog) if (!present.has(c.id)) add('missingFood', c.id);
  for (const [id, e] of entries) {
    if (!ids.has(id)) add('unknownFood', id);
    if (!isObj(e)) {
      add('badShape', id);
      continue;
    }
    for (const k of Object.keys(e)) if (!KEYS.includes(k)) add('unknownKey', `${id}.${k}`);
    if (!(AISLES as readonly unknown[]).includes(e.aisle)) add('badAisle', `${id}.aisle`);
    if (has(e, 'buyUnit') && !(INGREDIENT_UNITS as readonly unknown[]).includes(e.buyUnit))
      add('badUnit', `${id}.buyUnit`);
    if (has(e, 'gramsEach')) {
      const g = e.gramsEach;
      const { min, max } = RECIPE_BOUNDS.gramsEach;
      if (typeof g !== 'number' || !Number.isFinite(g) || g < min || g > max)
        add('badGramsEach', `${id}.gramsEach`);
    }
    if (e.buyUnit === 'unit' && !has(e, 'gramsEach')) add('unitNeedsGramsEach', `${id}.buyUnit`);
    if (has(e, 'packs')) checkPacks(id, e.packs, add);
    if (has(e, 'buyAs')) checkBuyAs(id, e.buyAs, content, ids, add);
    if (has(e, 'cookedWeight') && typeof e.cookedWeight !== 'boolean')
      add('badShape', `${id}.cookedWeight`);
  }
  return { ok: errors.length === 0, errors };
}

function checkPacks(
  id: string,
  packs: unknown,
  add: (code: GroceryIssueCode, path: string) => void,
): void {
  const { max, min, maxSize } = GROCERY_BOUNDS.packs;
  if (!Array.isArray(packs)) {
    add('badPack', `${id}.packs`);
    return;
  }
  if (packs.length > max || packs.length === 0) add('badPack', `${id}.packs`);
  const seen = new Set<unknown>();
  packs.forEach((p: unknown, i) => {
    if (typeof p !== 'number' || !Number.isInteger(p) || p < min || p > maxSize || seen.has(p))
      add('badPack', `${id}.packs[${String(i)}]`);
    seen.add(p);
  });
}

function checkBuyAs(
  id: string,
  b: unknown,
  content: Record<string, unknown>,
  ids: ReadonlySet<string>,
  add: (code: GroceryIssueCode, path: string) => void,
): void {
  if (!isObj(b) || typeof b.foodId !== 'string') {
    add('badShape', `${id}.buyAs`);
    return;
  }
  const f = b.factor;
  const { min, max } = GROCERY_BOUNDS.factor;
  if (typeof f !== 'number' || !Number.isFinite(f) || f < min || f > max)
    add('badFactor', `${id}.buyAs.factor`);
  const target = has(content, b.foodId) ? content[b.foodId] : undefined;
  if (b.foodId === id || !ids.has(b.foodId) || !isObj(target) || has(target, 'buyAs'))
    add('buyAsChain', `${id}.buyAs.foodId`);
}

/** Joins the catalog (`name`, `basis`, density) with the grocery reference. Foods without a line are left out. */
export function groceryFoods(
  catalog: readonly Pick<CatalogEntry, 'id' | 'name' | 'basis' | 'densityGPerMl'>[],
  content: GroceryContent,
): GroceryFoods {
  const map = new Map<string, GroceryFood>();
  for (const c of catalog) {
    if (!has(content, c.id)) continue;
    const e = content[c.id];
    if (!e) continue;
    map.set(c.id, {
      name: c.name,
      basis: c.basis,
      aisle: e.aisle,
      ...(c.densityGPerMl === undefined ? {} : { densityGPerMl: c.densityGPerMl }),
      ...(e.buyUnit === undefined ? {} : { buyUnit: e.buyUnit }),
      ...(e.gramsEach === undefined ? {} : { gramsEach: e.gramsEach }),
      ...(e.packs === undefined ? {} : { packs: e.packs }),
      ...(e.buyAs === undefined ? {} : { buyAs: e.buyAs }),
      ...(e.cookedWeight === undefined ? {} : { cookedWeight: e.cookedWeight }),
    });
  }
  return map;
}
