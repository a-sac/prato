import type { CatalogEntry } from '../foods/types';
import type { GroceryContent } from '../grocery/content';
import type { Issue } from '../result';
import { isPlainText } from '../text';
import { SEASONAL, SEASONAL_SOURCES, type SeasonalCalendar, type SeasonalIssueCode } from './types';

const ID_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const KEYS = ['id', 'foodIds', 'buy', 'phrase', 'months', 'sources'];

/**
 * Total check of the seasonal calendar against the committed catalog, grocery reference and
 * allergens. Never throws; the same input always gives the same issues.
 */
export function validateSeasonalCalendar(
  input: unknown,
  catalog: readonly Pick<CatalogEntry, 'id' | 'category'>[],
  grocery: GroceryContent,
  allergens: Readonly<Record<string, readonly string[]>>,
): { readonly ok: boolean; readonly errors: readonly Issue<SeasonalIssueCode>[] } {
  const errors: Issue<SeasonalIssueCode>[] = [];
  const add = (code: SeasonalIssueCode, path: string): void => {
    errors.push({ code, path });
  };
  if (
    !isObj(input) ||
    input.version !== 1 ||
    input.region !== 'PT-continente' ||
    !Array.isArray(input.items) ||
    input.items.length > SEASONAL.maxItems ||
    Object.keys(input).some((k) => !['version', 'region', 'items'].includes(k))
  ) {
    return { ok: false, errors: [{ code: 'badShape', path: '' }] };
  }
  const cat = new Map(catalog.map((c) => [c.id, c.category]));
  const hasOwn = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
  const ids = new Set<string>();
  const usedFoods = new Set<string>();
  let prev: string | null = null;
  input.items.forEach((raw: unknown, i) => {
    const p = `items[${String(i)}]`;
    if (!isObj(raw) || Object.keys(raw).some((k) => !KEYS.includes(k))) {
      add('badShape', p);
      return;
    }
    const { id, foodIds, buy, phrase, months, sources } = raw;
    if (
      !Array.isArray(foodIds) ||
      !Array.isArray(months) ||
      !Array.isArray(sources) ||
      !(buy === null || typeof buy === 'string') ||
      !(phrase === null || typeof phrase === 'string')
    ) {
      add('badShape', p);
      return;
    }
    if (
      typeof id !== 'string' ||
      !ID_RE.test(id) ||
      id.length > 60 ||
      (prev !== null && id < prev)
    ) {
      add('badId', `${p}.id`);
    } else {
      if (ids.has(id)) add('duplicate', `${p}.id`);
      ids.add(id);
      prev = id;
    }
    if (foodIds.length < 1 || foodIds.length > 8) add('badShape', `${p}.foodIds`);
    const own = new Set<string>();
    foodIds.forEach((f: unknown, j) => {
      const fp = `${p}.foodIds[${String(j)}]`;
      if (typeof f !== 'string') {
        add('badShape', fp);
        return;
      }
      if (own.has(f) || usedFoods.has(f)) add('duplicate', fp);
      own.add(f);
      if (!cat.has(f)) {
        add('unknownFood', fp);
        return;
      }
      const c = cat.get(f);
      if (c !== 'fruit' && c !== 'vegetables') add('notProduce', fp);
      if (hasOwn(allergens, f) && (allergens[f]?.length ?? 0) > 0) add('allergen', fp);
    });
    for (const f of own) usedFoods.add(f);
    const okMonths =
      months.length >= 1 &&
      months.length <= 12 &&
      months.every(
        (m: unknown, j) =>
          typeof m === 'number' &&
          Number.isInteger(m) &&
          m >= 1 &&
          m <= 12 &&
          (j === 0 || m > (months[j - 1] as number)),
      );
    if (!okMonths) add('badMonths', `${p}.months`);
    else if (months.length === 12) add('yearRound', `${p}.months`);
    if (buy !== null) {
      const row = hasOwn(grocery, buy) ? grocery[buy] : undefined;
      if (
        !own.has(buy) ||
        row?.aisle !== 'produce' ||
        row.buyAs !== undefined ||
        row.cookedWeight === true ||
        buy.includes('-cozid')
      ) {
        add('badBuy', `${p}.buy`);
      }
    }
    const phraseOk =
      phrase !== null &&
      phrase.length >= SEASONAL.phraseMin &&
      phrase.length <= SEASONAL.phraseMax &&
      isPlainText(phrase) &&
      phrase === phrase.trim() &&
      /^\p{Ll}/u.test(phrase);
    if ((buy === null) !== (phrase === null) || (phrase !== null && !phraseOk)) {
      add('badPhrase', `${p}.phrase`);
    }
    if (
      sources.length < 1 ||
      sources.some((s: unknown) => !(SEASONAL_SOURCES as readonly unknown[]).includes(s)) ||
      new Set(sources).size !== sources.length
    ) {
      add('badSource', `${p}.sources`);
    }
  });
  return { ok: errors.length === 0, errors };
}

export type { SeasonalCalendar };
