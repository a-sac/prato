import { applyListOps } from '@prato/domain';
import type { ListItem } from '@prato/domain';
import { vi } from 'vitest';
import type { ListItemBody, ListWeek, ShoppingApi, ShoppingBody } from '@/shopping/list-api';

/** Synthetic Monday starts (never real data). */
export const THIS_START = '2025-12-08';
export const NEXT_START = '2025-12-15';

export const itemBody = (id: string, patch: Partial<ListItemBody> = {}): ListItemBody => ({
  id,
  start: THIS_START,
  key: `food:${id}`,
  name: `Item ${id}`,
  aisle: 'dryGoods',
  unit: 'g',
  qty: 500,
  packs: [],
  cooked: false,
  check: false,
  origins: ['meal'],
  uses: [],
  checked: false,
  atHome: false,
  ...patch,
});

export function shoppingBody(patch: Partial<ShoppingBody> = {}): ShoppingBody {
  const week = (start: string): ListWeek => ({ start, status: 'none', list: null });
  return {
    weeks: [week(THIS_START), week(NEXT_START)],
    items: [],
    recipes: {},
    ...patch,
  };
}

const toItem = (i: ListItemBody): ListItem => ({
  ...i,
  checkedAt: i.checked ? 1 : 0,
  atHomeAt: i.atHome ? 1 : 0,
  removed: false,
  removedAt: 0,
});

/**
 * A fake `ShoppingApi` that runs the real domain `applyListOps` over an in-memory list, so it
 * cannot drift from 042a's rules. `state.items` is the full stored list (tombstones included).
 */
export function fakeShopping(initial: ShoppingBody = shoppingBody()) {
  const state = {
    body: structuredClone(initial),
    items: initial.items.map(toItem),
  };
  const view = (): ShoppingBody => ({
    ...structuredClone(state.body),
    items: state.items
      .filter((i) => !i.removed)
      .map((i) => ({
        id: i.id,
        start: i.start,
        key: i.key,
        name: i.name,
        aisle: i.aisle,
        unit: i.unit,
        qty: i.qty,
        packs: i.packs.map((p) => ({ ...p })),
        cooked: i.cooked,
        check: i.check,
        origins: [...i.origins],
        uses: [...i.uses],
        checked: i.checked,
        atHome: i.atHome,
      })),
  });
  const get = vi.fn<ShoppingApi['get']>(() => Promise.resolve(view()));
  const ops = vi.fn<ShoppingApi['ops']>((list) => {
    const res = applyListOps(state.items, list, {
      now: Date.now(),
      product: (key) =>
        key === 'food:leite-meio-gordo'
          ? { name: 'Leite meio-gordo', aisle: 'dairy', unit: 'ml' }
          : key.startsWith('name:')
            ? { name: key.slice(5), aisle: 'other', unit: 'unit' }
            : undefined,
    });
    state.items = [...res.items];
    return Promise.resolve({ ok: true, body: view(), ignored: res.ignored });
  });
  const generate = vi.fn<ShoppingApi['generate']>(() =>
    Promise.resolve({ ok: false, error: { status: 404 } }),
  );
  return { get, ops, generate, state } satisfies ShoppingApi & { state: typeof state };
}
