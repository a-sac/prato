import type { IsoDate } from '../dates';
import type { CatalogEntry } from '../foods/types';
import { buildNameIndex, uniqueHit } from '../foods/mapping';
import { normaliseName } from '../foods/normalise';
import { matchTier, SUGGEST_MIN_CHARS } from '../foods/suggest';
import type { IngredientUnit } from '../recipes/types';
import { cmp, compareLines, compareRefs } from './aggregate';
import { AISLES, type Aisle } from './aisles';
import { PRODUCT_BOUNDS } from './bounds';
import { buyUnitOf, nameItemKey } from './convert';
import { validRecurringQty, RECURRING_EVERY, type Recurring } from './recurring';
import type { CheckLine, GroceryFoods, ItemKey, ShoppingLine, ShoppingList } from './types';
import { NO_USAGE, usageScore, type ProductUsage } from './usage';

export interface Product {
  readonly key: ItemKey;
  readonly name: string;
  readonly aliases: readonly string[];
  readonly aisle: Aisle;
  readonly unit: IngredientUnit;
  readonly packs?: readonly number[];
  readonly source: 'food' | 'reference' | 'custom';
}

/** One generic non-food or pantry entry (`content/products/reference.json`). */
export interface ProductReferenceEntry {
  readonly name: string;
  readonly aliases?: readonly string[];
  readonly aisle: Aisle;
}

/** The household's row for a key: its own product (custom) and/or usage and recurring fields. */
export interface HouseholdProduct {
  readonly key: ItemKey;
  readonly custom: { readonly name: string; readonly aisle: Aisle } | null;
  readonly usage: ProductUsage;
  readonly recurring: Recurring | null;
  readonly archived?: boolean;
}

export interface ProductCandidate {
  readonly key: ItemKey;
  /** Normalised name. */
  readonly norm: string;
  /** Normalised name, aliases and the names of foods bought as this one. */
  readonly texts: readonly string[];
}

export interface ProductIndex {
  readonly products: ReadonlyMap<ItemKey, Product>;
  readonly usage: ReadonlyMap<ItemKey, ProductUsage>;
  readonly recurring: ReadonlyMap<ItemKey, Recurring>;
  readonly names: ReadonlyMap<string, ReadonlySet<string>>;
  readonly candidates: readonly ProductCandidate[];
}

export interface ProductIndexInput {
  readonly catalog: readonly Pick<CatalogEntry, 'id' | 'name' | 'aliases'>[];
  readonly foods: GroceryFoods;
  readonly reference: readonly ProductReferenceEntry[];
  readonly household: readonly HouseholdProduct[];
}

export const nameKey = nameItemKey;

const validName = (s: string): boolean =>
  s.length >= 1 && s.length <= PRODUCT_BOUNDS.nameMax && normaliseName(s) !== '';

const isAisle = (a: unknown): a is Aisle => (AISLES as readonly unknown[]).includes(a);

const validRecurring = (r: Recurring, unit: IngredientUnit): boolean =>
  (RECURRING_EVERY as readonly number[]).includes(r.everyWeeks) && validRecurringQty(r.qty, unit);

/** Merges foods, reference and the household's own products (food beats reference beats custom). */
export function productIndex(input: ProductIndexInput): ProductIndex {
  const products = new Map<ItemKey, Product>();
  const extras = new Map<ItemKey, string[]>();

  for (const c of input.catalog) {
    const f = input.foods.get(c.id);
    if (!f) continue;
    if (f.buyAs) {
      const list = extras.get(`food:${f.buyAs.foodId}`) ?? [];
      list.push(c.name, ...c.aliases);
      extras.set(`food:${f.buyAs.foodId}`, list);
      continue;
    }
    const key = `food:${c.id}`;
    if (products.has(key)) continue;
    products.set(key, {
      key,
      name: c.name,
      aliases: c.aliases,
      aisle: f.aisle,
      unit: buyUnitOf(f),
      ...(f.packs === undefined ? {} : { packs: f.packs }),
      source: 'food',
    });
  }
  // Food beats reference beats custom: a product whose name or alias equals an owner's text merges into it.
  const owners = (): Map<string, Set<ItemKey>> => new Map();
  const claim = (map: Map<string, Set<ItemKey>>, key: ItemKey, texts: readonly string[]): void => {
    for (const t of texts.map(normaliseName)) {
      const set = map.get(t) ?? new Set<ItemKey>();
      set.add(key);
      map.set(t, set);
    }
  };
  const lookup = (
    map: Map<string, Set<ItemKey>>,
    texts: readonly string[],
  ): ItemKey | undefined => {
    const hits = new Set<ItemKey>();
    for (const t of texts.map(normaliseName)) for (const k of map.get(t) ?? []) hits.add(k);
    const [only] = hits.size === 1 ? [...hits] : [];
    return only;
  };
  const foodOwners = owners();
  for (const p of products.values())
    claim(foodOwners, p.key, [p.name, ...p.aliases, ...(extras.get(p.key) ?? [])]);
  const refOwners = owners();
  const redirect = new Map<ItemKey, ItemKey>();

  for (const r of input.reference) {
    if (!validName(r.name) || !isAisle(r.aisle)) continue;
    const key = nameKey(r.name);
    if (products.has(key)) continue;
    const aliases = r.aliases ?? [];
    const target = lookup(foodOwners, [r.name, ...aliases]);
    if (target) {
      redirect.set(key, target);
      continue;
    }
    products.set(key, {
      key,
      name: r.name,
      aliases,
      aisle: r.aisle,
      unit: 'unit',
      source: 'reference',
    });
    claim(refOwners, key, [r.name, ...aliases]);
  }
  for (const h of input.household) {
    if (h.archived === true || !h.custom || !validName(h.custom.name)) continue;
    if (h.key !== nameKey(h.custom.name) || products.has(h.key) || !isAisle(h.custom.aisle))
      continue;
    const target = lookup(foodOwners, [h.custom.name]) ?? lookup(refOwners, [h.custom.name]);
    if (target) {
      redirect.set(h.key, target);
      continue;
    }
    products.set(h.key, {
      key: h.key,
      name: h.custom.name,
      aliases: [],
      aisle: h.custom.aisle,
      unit: 'unit',
      source: 'custom',
    });
  }

  const targetOf = (key: ItemKey): ItemKey | undefined => {
    if (products.has(key)) return key;
    const r = redirect.get(key);
    if (r) return r;
    if (!key.startsWith('name:')) return undefined;
    const text = key.slice(5);
    return lookup(foodOwners, [text]) ?? lookup(refOwners, [text]);
  };
  const usage = new Map<ItemKey, ProductUsage>();
  const recurring = new Map<ItemKey, Recurring>();
  // Direct rows first, then rows that merged into another key fill what is still empty.
  const rows = input.household.filter((h) => h.archived !== true);
  for (const direct of [true, false]) {
    for (const h of rows) {
      const key = targetOf(h.key);
      const p = key === undefined ? undefined : products.get(key);
      if (!key || !p || (key === h.key) !== direct) continue;
      if (!usage.has(key) && Number.isFinite(h.usage.freq) && h.usage.freq > 0)
        usage.set(key, h.usage);
      if (!recurring.has(key) && h.recurring && validRecurring(h.recurring, p.unit))
        recurring.set(key, h.recurring);
    }
  }

  const sorted = [...products.values()].sort((a, b) =>
    a.key < b.key ? -1 : a.key > b.key ? 1 : 0,
  );
  const names = buildNameIndex(
    sorted.map((p) => ({
      id: p.key,
      name: p.name,
      aliases: [...p.aliases, ...(extras.get(p.key) ?? [])],
    })),
  );
  const candidates = sorted.map((p) => ({
    key: p.key,
    norm: normaliseName(p.name),
    texts: [p.name, ...p.aliases, ...(extras.get(p.key) ?? [])].map(normaliseName),
  }));
  return { products, usage, recurring, names, candidates };
}

export type ResolvedProduct =
  | { readonly existing: Product }
  | { readonly new: { readonly key: ItemKey; readonly name: string; readonly aisle: Aisle } }
  | { readonly invalid: 'badName' };

interface Ranked {
  readonly c: ProductCandidate;
  /** 0 exact (name or alias), 1 name prefix, 2 word prefix of the name or an alias. */
  readonly tier: number;
}

function matches(index: ProductIndex, q: string, exclude: ReadonlySet<ItemKey>): Ranked[] {
  const out: Ranked[] = [];
  for (const c of index.candidates) {
    if (exclude.has(c.key)) continue;
    const tier = matchTier(c.norm, c.texts, q);
    if (tier !== undefined) out.push({ c, tier });
  }
  return out;
}

export interface SuggestOptions {
  readonly limit?: number;
  readonly exclude?: Iterable<ItemKey>;
}

/** Up to `limit` products for a query: exact first, then most bought, then tier, name and key. */
export function suggestProducts(
  index: ProductIndex,
  query: string,
  today: IsoDate,
  opts: SuggestOptions = {},
): readonly Product[] {
  const { limit = 8 } = opts;
  const q = normaliseName(query);
  if (q.length < SUGGEST_MIN_CHARS || limit <= 0) return [];
  const score = (key: ItemKey): number => usageScore(index.usage.get(key) ?? NO_USAGE, today);
  const ranked = matches(index, q, new Set(opts.exclude)).map((r) => ({ ...r, s: score(r.c.key) }));
  ranked.sort(
    (a, b) =>
      Number(b.tier === 0) - Number(a.tier === 0) ||
      b.s - a.s ||
      a.tier - b.tier ||
      cmp(a.c.norm, b.c.norm) ||
      cmp(a.c.key, b.c.key),
  );
  return ranked.slice(0, limit).flatMap((r) => index.products.get(r.c.key) ?? []);
}

/** The products the household buys, best first (score > 0). */
export function frequentProducts(
  index: ProductIndex,
  today: IsoDate,
  opts: SuggestOptions = {},
): readonly Product[] {
  const { limit = 6 } = opts;
  const exclude = new Set(opts.exclude);
  const scored: { p: Product; s: number; norm: string }[] = [];
  for (const [key, u] of index.usage) {
    const p = index.products.get(key);
    const s = usageScore(u, today);
    if (p && s > 0 && !exclude.has(key)) scored.push({ p, s, norm: normaliseName(p.name) });
  }
  scored.sort((a, b) => b.s - a.s || cmp(a.norm, b.norm) || cmp(a.p.key, b.p.key));
  return scored.slice(0, Math.max(0, limit)).map((x) => x.p);
}

/** The aisle of the best match for the text (usage ignored), else `other`. */
export function guessAisle(index: ProductIndex, text: string): Aisle {
  const q = normaliseName(text);
  if (q.length < SUGGEST_MIN_CHARS) return 'other';
  const [first] = matches(index, q, new Set()).sort(
    (a, b) => a.tier - b.tier || cmp(a.c.norm, b.c.norm) || cmp(a.c.key, b.c.key),
  );
  return (first ? index.products.get(first.c.key)?.aisle : undefined) ?? 'other';
}

/** The product a typed text means: a unique name or alias hit, an existing `name:` key, or a new one. */
export function resolveProduct(index: ProductIndex, text: string): ResolvedProduct {
  const name = text.trim();
  if (!validName(name)) return { invalid: 'badName' };
  const hit = uniqueHit(index.names, name);
  const hitProduct = hit === undefined ? undefined : index.products.get(hit);
  if (hitProduct) return { existing: hitProduct };
  const key = nameKey(name);
  const same = index.products.get(key);
  if (same) return { existing: same };
  return { new: { key, name, aisle: guessAisle(index, name) } };
}

/** Sets the aisle and name of `name:` lines that are in the index, then re-sorts. Nothing else changes. */
export function withProductAisles(list: ShoppingList, index: ProductIndex): ShoppingList {
  const fix = <T extends CheckLine | ShoppingLine>(l: T): T => {
    const p = l.item.startsWith('name:') ? index.products.get(l.item) : undefined;
    return p ? { ...l, name: p.name, aisle: p.aisle } : l;
  };
  return {
    lines: list.lines.map(fix).sort(compareLines),
    toCheck: list.toCheck.map(fix).sort(compareRefs),
    atHome: list.atHome.map(fix).sort(compareRefs),
  };
}
