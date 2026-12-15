/**
 * Shopping list store (spec 042b, ADR-091): the household's `shopping_list` and `shopping_item`
 * rows to and from the domain's `ListItem`, and the write of client ops. Reached as
 * `sdb.shopping`; every statement is filtered by the scope's household, and there is no person
 * column anywhere in these tables. Ops are applied by the domain's `applyListOps` (the model that
 * the client overlay runs too) on the household's rows read under a row lock, so two writers
 * serialise and the result is the same as the pure model's, whatever the order of the ops.
 */
import {
  type Aisle,
  addDays,
  type ApplyOptions,
  applyListOps,
  type IngredientUnit,
  type IsoDate,
  type ItemKey,
  LIST_BOUNDS,
  type ListItem,
  type ListOp,
  localIsoDate,
  type Origin,
  type PackCount,
  weekStart,
} from '@prato/domain';
import { and, eq, inArray, lt, or, sql } from 'drizzle-orm';
import { household, shoppingItem, shoppingList } from './schema.ts';
import type { Scope } from './scoped.ts';
import type { Db } from './types.ts';

const DAY_MS = 86_400_000;
const LISBON = 'Europe/Lisbon';

export interface ShoppingListRow {
  readonly start: IsoDate;
  readonly rev: number;
  readonly generatedAt: Date;
  /** The week's source stamp at generation (042c); `''` for a list never stamped. Server-only. */
  readonly sourceStamp: string;
}

export interface ShoppingSnapshot {
  readonly lists: readonly ShoppingListRow[];
  /** Every stored item of the household (tombstones included): the model's full state. */
  readonly items: readonly ListItem[];
}

export interface ShoppingApplied {
  readonly applied: number;
  readonly ignored: number;
  /** Keys of items whose `checked` flag went false to true in this batch. */
  readonly newlyChecked: readonly ItemKey[];
}

export interface ShoppingStore {
  /** The household's lists and items. */
  read(): Promise<ShoppingSnapshot>;
  /** Applies ops under a household lock, writes the changes and purges old rows. */
  apply(ops: readonly ListOp[], opts: ApplyOptions): Promise<ShoppingApplied>;
  /**
   * Stores a generated week list (042c) under the household lock: compare-and-swap on the list's
   * `rev` (`expectRev: null` = no list yet), `merge` maps the household's current items to the new
   * ones, and only the week's generated rows are written (manual items and other weeks never).
   * Returns `stale` when the list moved on.
   */
  generate(
    start: IsoDate,
    expectRev: number | null,
    merge: (items: readonly ListItem[]) => readonly ListItem[],
    stamp: { readonly sourceStamp: string; readonly at: Date },
  ): Promise<{ readonly ok: true; readonly rev: number } | { readonly ok: false }>;
}

/** The stored columns of a generated item (everything but ids and household). */
function generatedColumns(i: ListItem) {
  return {
    itemKey: i.key,
    name: i.name,
    aisle: i.aisle,
    unit: i.unit,
    qty: i.qty,
    packs: i.packs.map((p) => ({ size: p.size, count: p.count })),
    cooked: i.cooked,
    toCheck: i.check,
    fromMeal: i.origins.includes('meal'),
    fromRecurring: i.origins.includes('recurring'),
    uses: [...i.uses],
    checked: i.checked,
    checkedAt: i.checkedAt,
    atHome: i.atHome,
    atHomeAt: i.atHomeAt,
    removed: i.removed,
    removedAt: i.removedAt,
  };
}

class StaleList extends Error {
  override readonly name = 'StaleList';
}

type ItemRow = typeof shoppingItem.$inferSelect;

function isPack(p: unknown): p is PackCount {
  if (typeof p !== 'object' || p === null) return false;
  const o = p as Record<string, unknown>;
  return typeof o.size === 'number' && typeof o.count === 'number';
}

/** A stored row as the domain's `ListItem`; `start` comes from the item's list (null: manual). */
export function toListItem(r: ItemRow, start: IsoDate | null): ListItem {
  const origins: Origin[] = [
    ...(r.fromMeal ? (['meal'] as const) : []),
    ...(r.fromRecurring ? (['recurring'] as const) : []),
    ...(r.listId === null ? (['manual'] as const) : []),
  ];
  return {
    id: r.id,
    start,
    key: r.itemKey,
    name: r.name,
    aisle: r.aisle as Aisle,
    unit: r.unit as IngredientUnit,
    qty: r.qty,
    packs: Array.isArray(r.packs) ? r.packs.filter(isPack) : [],
    cooked: r.cooked,
    check: r.toCheck,
    origins,
    uses: r.uses,
    checked: r.checked,
    checkedAt: r.checkedAt,
    atHome: r.atHome,
    atHomeAt: r.atHomeAt,
    removed: r.removed,
    removedAt: r.removedAt,
  };
}

type ListRowDb = typeof shoppingList.$inferSelect;

/**
 * The snapshot of already-read rows. An item whose list is not among `lists` (one generated after
 * the lists were read) is left out: showing it as a manual item would be wrong.
 */
export function snapshotOf(
  lists: readonly ListRowDb[],
  rows: readonly ItemRow[],
): ShoppingSnapshot {
  const startOf = new Map(lists.map((l) => [l.id, l.start]));
  return {
    lists: lists.map((l) => ({
      start: l.start,
      rev: l.rev,
      generatedAt: l.generatedAt,
      sourceStamp: l.sourceStamp,
    })),
    items: rows
      .filter((r) => r.listId === null || startOf.has(r.listId))
      .map((r) => toListItem(r, r.listId === null ? null : (startOf.get(r.listId) ?? null))),
  };
}

export function shoppingOps(db: Db, scope: Scope): ShoppingStore {
  const hid = scope.householdId;

  async function readIn(tx: Db): Promise<ShoppingSnapshot> {
    const lists = await tx
      .select()
      .from(shoppingList)
      .where(eq(shoppingList.householdId, hid))
      .orderBy(shoppingList.start);
    const rows = await tx.select().from(shoppingItem).where(eq(shoppingItem.householdId, hid));
    return snapshotOf(lists, rows);
  }

  /** Serialises every writer of this household's list (ops and generation). */
  async function lock(tx: Db): Promise<void> {
    // NO KEY UPDATE, not UPDATE: FK checks on unrelated inserts take FOR KEY SHARE, which only the
    // latter would block.
    await tx
      .select({ id: household.id })
      .from(household)
      .where(eq(household.id, hid))
      .for('no key update');
  }

  return Object.freeze({
    // One consistent snapshot of lists and items, so a concurrent generation is seen whole or not.
    read: () =>
      db.transaction((tx) => readIn(tx), {
        isolationLevel: 'repeatable read',
        accessMode: 'read only',
      }),

    async apply(ops, opts) {
      return db.transaction(async (tx) => {
        await lock(tx);

        // Purge first, so expired rows neither count to the caps nor linger: manual items removed
        // or checked more than `purgeDays` ago, and lists older than last week (items cascade).
        const horizon = opts.now - LIST_BOUNDS.purgeDays * DAY_MS;
        await tx
          .delete(shoppingItem)
          .where(
            and(
              eq(shoppingItem.householdId, hid),
              sql`${shoppingItem.listId} IS NULL`,
              or(
                and(eq(shoppingItem.removed, true), lt(shoppingItem.removedAt, horizon)),
                and(eq(shoppingItem.checked, true), lt(shoppingItem.checkedAt, horizon)),
              ),
            ),
          );
        const oldest = addDays(weekStart(localIsoDate(opts.now, LISBON)), -7);
        await tx
          .delete(shoppingList)
          .where(and(eq(shoppingList.householdId, hid), lt(shoppingList.start, oldest)));

        const before = (await readIn(tx)).items;
        // An add whose id already belongs to another household is ignored with every op on that id,
        // exactly like an op on an unknown id: nothing says the id exists elsewhere.
        const mine = new Set(before.map((i) => i.id));
        const addIds = [
          ...new Set(ops.flatMap((o) => (o.op === 'add' && !mine.has(o.id) ? [o.id] : []))),
        ].slice(0, LIST_BOUNDS.opsMax);
        const taken =
          addIds.length === 0
            ? []
            : await tx
                .select({ id: shoppingItem.id })
                .from(shoppingItem)
                .where(inArray(shoppingItem.id, addIds));
        const blocked = new Set(taken.map((r) => r.id));
        const usable = ops.filter((o) => !blocked.has(o.id));
        const result = applyListOps(before, usable, opts);
        const foreign = ops.length - usable.length;

        const was = new Map(before.map((i) => [i.id, i]));
        const inserts: (typeof shoppingItem.$inferInsert)[] = [];
        const newlyChecked: ItemKey[] = [];
        for (const item of result.items) {
          const prev = was.get(item.id);
          if (!prev) {
            inserts.push({
              id: item.id,
              householdId: hid,
              listId: null,
              itemKey: item.key,
              name: item.name,
              aisle: item.aisle,
              unit: item.unit,
              qty: null,
              packs: [],
              checked: item.checked,
              checkedAt: item.checkedAt,
              atHome: item.atHome,
              atHomeAt: item.atHomeAt,
              removed: item.removed,
              removedAt: item.removedAt,
            });
            if (item.checked) newlyChecked.push(item.key);
            continue;
          }
          if (
            prev.checked === item.checked &&
            prev.checkedAt === item.checkedAt &&
            prev.atHome === item.atHome &&
            prev.atHomeAt === item.atHomeAt &&
            prev.removed === item.removed &&
            prev.removedAt === item.removedAt
          )
            continue;
          if (!prev.checked && item.checked) newlyChecked.push(item.key);
          await tx
            .update(shoppingItem)
            .set({
              checked: item.checked,
              checkedAt: item.checkedAt,
              atHome: item.atHome,
              atHomeAt: item.atHomeAt,
              removed: item.removed,
              removedAt: item.removedAt,
            })
            .where(and(eq(shoppingItem.householdId, hid), eq(shoppingItem.id, item.id)));
        }
        // An id that exists in another household is not ours to take: the insert is skipped, and
        // answered exactly like any other ignored op.
        const stored =
          inserts.length === 0
            ? []
            : await tx
                .insert(shoppingItem)
                .values(inserts)
                .onConflictDoNothing()
                .returning({ id: shoppingItem.id });
        const lost = inserts.length - stored.length;
        return {
          applied: result.applied - lost,
          ignored: result.ignored + foreign + lost,
          newlyChecked: [...new Set(newlyChecked)],
        };
      });
    },

    async generate(start, expectRev, merge, stamp) {
      try {
        return await db.transaction(async (tx) => {
          await lock(tx);
          const [list] = await tx
            .select()
            .from(shoppingList)
            .where(and(eq(shoppingList.householdId, hid), eq(shoppingList.start, start)))
            .limit(1);
          if (expectRev === null ? list !== undefined : list?.rev !== expectRev)
            throw new StaleList();
          const rev = (list?.rev ?? 0) + 1;
          const [row] = list
            ? await tx
                .update(shoppingList)
                .set({
                  rev,
                  sourceStamp: stamp.sourceStamp,
                  generatedAt: stamp.at,
                  updatedAt: stamp.at,
                })
                .where(
                  and(
                    eq(shoppingList.householdId, hid),
                    eq(shoppingList.id, list.id),
                    eq(shoppingList.rev, list.rev),
                  ),
                )
                .returning({ id: shoppingList.id })
            : await tx
                .insert(shoppingList)
                .values({
                  householdId: hid,
                  start,
                  rev,
                  sourceStamp: stamp.sourceStamp,
                  generatedAt: stamp.at,
                })
                .onConflictDoNothing()
                .returning({ id: shoppingList.id });
          if (!row) throw new StaleList();

          const before = (await readIn(tx)).items;
          const next = merge(before).filter((i) => i.start === start);
          const was = new Map(before.filter((i) => i.start === start).map((i) => [i.id, i]));
          const keep = new Set(next.map((i) => i.id));
          const dropped = [...was.keys()].filter((id) => !keep.has(id));
          if (dropped.length > 0)
            await tx
              .delete(shoppingItem)
              .where(
                and(
                  eq(shoppingItem.householdId, hid),
                  eq(shoppingItem.listId, row.id),
                  inArray(shoppingItem.id, dropped),
                ),
              );
          const inserts: (typeof shoppingItem.$inferInsert)[] = [];
          for (const item of next) {
            const prev = was.get(item.id);
            const cols = generatedColumns(item);
            if (!prev) {
              inserts.push({
                id: item.id,
                householdId: hid,
                listId: row.id,
                ...cols,
              });
              continue;
            }
            // Unchanged lines cost no statement while the household lock is held.
            if (JSON.stringify(generatedColumns(prev)) === JSON.stringify(cols)) continue;
            await tx
              .update(shoppingItem)
              .set({ ...cols, updatedAt: stamp.at })
              .where(
                and(
                  eq(shoppingItem.householdId, hid),
                  eq(shoppingItem.listId, row.id),
                  eq(shoppingItem.id, item.id),
                ),
              );
          }
          if (inserts.length > 0) await tx.insert(shoppingItem).values(inserts);
          return { ok: true as const, rev };
        });
      } catch (e) {
        if (e instanceof StaleList) return { ok: false as const };
        throw e;
      }
    },
  } satisfies ShoppingStore);
}
