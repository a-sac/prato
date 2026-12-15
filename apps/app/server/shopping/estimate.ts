/**
 * The household's cost estimate for one week's list (spec 064b): the shared basket (`basketLines`),
 * the live stores' products and recent price points, compared with the domain (`compareBasket`) and
 * summarised with the optional weekly budget and main store. Household-level data only (lists,
 * stores, prices, the household context): no person, meal, recipe or plan field ever reaches the
 * body. Money leaves as integer cents rounded outward (`low` floor, `mid` round, `high` ceil).
 */
import {
  addDays,
  basketLines,
  compareBasket,
  type BudgetStatus,
  type IngredientUnit,
  type IsoDate,
  type Money3,
  PRICE_BOUNDS,
  type Split,
  summariseBasket,
  type StoreSummary,
  type Verdict,
} from '@prato/domain';
import { readHouseholdContext, StoredContextInvalid } from '../context/store.ts';
import type { ScopedDb } from '../db/scoped.ts';
import { toPricePoint } from '../prices/record.ts';

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const out = (m: Money3): Money3 => ({
  low: Math.floor(m.low),
  mid: Math.round(m.mid),
  high: Math.ceil(m.high),
});

export interface EstimateStoreBody extends Omit<StoreSummary, 'low' | 'mid' | 'high'>, Money3 {
  name: string;
}

export interface EstimateBody {
  start: IsoDate;
  lines: number;
  settings: { budgetCents: number | null; mainStoreId: string | null };
  stores: EstimateStoreBody[];
  verdict:
    | { kind: 'unknown'; reason: 'noPrices' | 'oneStore' | 'lowCoverage' }
    | { kind: 'cheapest'; storeId: string; saving: Money3 }
    | { kind: 'similar'; storeIds: string[] };
  split: {
    primary: string;
    secondary: string;
    moved: string[];
    fills: string[];
    saving: Money3;
  } | null;
  reference: (Money3 & { storeId: string; missing: number }) | null;
  missing: string[];
  budget: { status: BudgetStatus['status']; over: Money3 | null } | null;
  names: Record<string, string>;
}

function verdictOut(v: Verdict): EstimateBody['verdict'] {
  if (v.kind === 'cheapest') return { kind: 'cheapest', storeId: v.storeId, saving: out(v.saving) };
  if (v.kind === 'similar') return { kind: 'similar', storeIds: [...v.storeIds] };
  return { kind: 'unknown', reason: v.reason };
}

function splitOut(s: Split | null): EstimateBody['split'] {
  if (!s) return null;
  return {
    primary: s.primary,
    secondary: s.secondary,
    moved: [...s.moved],
    fills: [...s.fills],
    saving: out(s.saving),
  };
}

export async function readEstimate(
  sdb: ScopedDb,
  start: IsoDate,
  today: IsoDate,
): Promise<EstimateBody> {
  const { items } = await sdb.shopping.read();
  const lines = basketLines(items, start, today);
  const keys = [...new Set(lines.map((l) => l.key))];

  const storeRows = await sdb.shared.select('store', { where: (t, o) => o.isNull(t.archivedAt) });
  const liveIds = new Set(storeRows.map((s) => s.id));
  const sps =
    keys.length === 0 || storeRows.length === 0
      ? []
      : await sdb.shared.select('store_product', {
          where: (t, o) => o.and(o.isNull(t.archivedAt), o.inArray(t.itemKey, keys)),
        });
  const liveSps = sps.filter((sp) => liveIds.has(sp.storeId));
  const since = addDays(today, -PRICE_BOUNDS.maxAgeDays);
  const pts =
    liveSps.length === 0
      ? []
      : await sdb.shared.select('price_point', {
          where: (t, o) =>
            o.and(
              o.inArray(
                t.storeProductId,
                liveSps.map((s) => s.id),
              ),
              o.gte(t.observedOn, since),
            ),
        });

  let settings: EstimateBody['settings'] = { budgetCents: null, mainStoreId: null };
  try {
    const { context } = await readHouseholdContext(sdb, today);
    const s = context.shopping;
    settings = {
      budgetCents: s?.budgetCents ?? null,
      mainStoreId: s?.mainStoreId && liveIds.has(s.mainStoreId) ? s.mainStoreId : null,
    };
  } catch (e) {
    if (!(e instanceof StoredContextInvalid)) throw e;
    console.error(['context_doc_invalid', ...e.codes].join(':'));
  }

  const spsByStore = new Map<string, typeof liveSps>();
  for (const sp of liveSps) {
    const l = spsByStore.get(sp.storeId);
    if (l) l.push(sp);
    else spsByStore.set(sp.storeId, [sp]);
  }
  const ptsByProduct = new Map<string, ReturnType<typeof toPricePoint>[]>();
  for (const p of pts) {
    const l = ptsByProduct.get(p.storeProductId);
    if (l) l.push(toPricePoint(p));
    else ptsByProduct.set(p.storeProductId, [toPricePoint(p)]);
  }
  const compareStores = storeRows.map((s) => {
    const own = spsByStore.get(s.id) ?? [];
    return {
      id: s.id,
      storeProducts: own.map((sp) => ({
        id: sp.id,
        key: sp.itemKey,
        unit: sp.unit as IngredientUnit,
        packSize: sp.packSize,
        loose: sp.loose,
        archived: false,
      })),
      points: own.flatMap((sp) => ptsByProduct.get(sp.id) ?? []),
    };
  });

  const summary = summariseBasket(compareBasket({ lines, stores: compareStores, today }), {
    mainStoreId: settings.mainStoreId,
    budgetCents: settings.budgetCents,
  });

  const storeName = new Map(storeRows.map((s) => [s.id, s.name] as const));
  const lineName = new Map(items.map((i) => [i.id, i.name] as const));
  const names: Record<string, string> = {};
  const addName = (id: string, name: string | undefined) => {
    if (name !== undefined) names[id] = name;
  };
  if (summary.split) {
    addName(summary.split.primary, storeName.get(summary.split.primary));
    addName(summary.split.secondary, storeName.get(summary.split.secondary));
    for (const id of [...summary.split.moved, ...summary.split.fills])
      addName(id, lineName.get(id));
  }
  for (const id of summary.missing) addName(id, lineName.get(id));
  const sortedNames = Object.fromEntries(Object.entries(names).sort(([a], [b]) => cmp(a, b)));

  return {
    start,
    lines: lines.length,
    settings,
    stores: summary.stores.map((s) => ({
      id: s.id,
      name: storeName.get(s.id) ?? '',
      ...out(s),
      coverage: s.coverage,
      eligible: s.eligible,
      confidence: s.confidence,
      priced: s.priced,
      missing: s.missing,
      assumed: s.assumed,
      promoLines: s.promoLines,
    })),
    verdict: verdictOut(summary.verdict),
    split: splitOut(summary.split),
    reference: summary.reference
      ? {
          storeId: summary.reference.storeId,
          ...out(summary.reference),
          missing: summary.reference.missing,
        }
      : null,
    missing: [...summary.missing],
    budget: summary.budget
      ? {
          status: summary.budget.status,
          over: summary.budget.over ? out(summary.budget.over) : null,
        }
      : null,
    names: sortedNames,
  };
}
