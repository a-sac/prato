/**
 * Household product store (spec 041c): `household_product` rows to and from the domain's
 * `HouseholdProduct`, and `recordBought`, which 042 calls on check-off. Uses only `shared` and
 * `transaction`, so every row is the caller's household's.
 */
import {
  type Aisle,
  bumpUsage,
  type HouseholdProduct,
  type IsoDate,
  type ProductIndex,
} from '@prato/domain';
import { retryOnUnique } from '../db/errors.ts';
import type { PROD_REGISTRY, Row, ScopedDb } from '../db/scoped.ts';
import { buildIndex } from './reference.ts';

export type ProductTxDb = Pick<ScopedDb, 'shared'>;
export type ProductStoreDb = ProductTxDb & {
  transaction<T>(fn: (tx: ProductTxDb) => Promise<T>): Promise<T>;
};

export type ProductRow = Row<(typeof PROD_REGISTRY)['shared']['household_product']>;

/** A row as the domain sees it. `last_week` and `recurring_from` are Mondays by construction. */
export function toHousehold(r: ProductRow): HouseholdProduct {
  const recurring =
    r.everyWeeks !== null && r.recurringQty !== null && r.recurringFrom !== null
      ? {
          everyWeeks: r.everyWeeks as 1 | 2 | 4,
          qty: r.recurringQty,
          from: r.recurringFrom,
        }
      : null;
  return {
    key: r.itemKey,
    custom: r.name !== null && r.aisle !== null ? { name: r.name, aisle: r.aisle as Aisle } : null,
    usage: { freq: r.freq, lastWeek: r.lastWeek },
    recurring,
    archived: r.archivedAt !== null,
  };
}

export async function loadRows(db: ProductTxDb): Promise<ProductRow[]> {
  return db.shared.select('household_product', {});
}

export function indexOf(rows: readonly ProductRow[]): ProductIndex {
  return buildIndex(rows.map(toHousehold));
}

/**
 * Counts one purchase for each known key (at most once per week, `bumpUsage`) in one transaction.
 * Unknown keys are ignored. Returns how many rows changed.
 */
export async function recordBought(
  db: ProductStoreDb,
  keys: readonly string[],
  today: IsoDate,
): Promise<number> {
  const wanted = [...new Set(keys)];
  if (wanted.length === 0) return 0;
  return retryOnUnique(() =>
    db.transaction(async (tx) => {
      const rows = await loadRows(tx);
      const index = indexOf(rows);
      let changed = 0;
      for (const key of wanted) {
        if (!index.products.has(key)) continue;
        const row = rows.find((r) => r.itemKey === key);
        const before = { freq: row?.freq ?? 0, lastWeek: row?.lastWeek ?? null };
        const after = bumpUsage(before, today);
        if (after === before) continue;
        if (row) {
          await tx.shared.update(
            'household_product',
            { freq: after.freq, lastWeek: after.lastWeek },
            (t, o) => o.eq(t.id, row.id),
          );
        } else {
          await tx.shared.insert('household_product', {
            itemKey: key,
            freq: after.freq,
            lastWeek: after.lastWeek,
          });
        }
        changed += 1;
      }
      return changed;
    }),
  );
}
