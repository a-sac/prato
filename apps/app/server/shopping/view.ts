/**
 * The household's shopping list as the client reads it (spec 042b AC1). Built from the household's
 * own rows only (`sdb.shopping`, `sdb.shared`); `qty` is the rounded buy, never the exact need, and
 * no row names a person. `weekChanged` compares the week's current source stamp (042c, read by the
 * trusted `sdb.weekPlanning.stamps`) with the one stored at generation; only the boolean leaves.
 */
import {
  addDays,
  AISLES,
  type Aisle,
  bankIdOf,
  cartExpired,
  type IsoDate,
  type ListItem,
  loadWeekDoc,
  type RecipeContent,
  weekStart,
  weekStatus,
} from '@prato/domain';
import type { ScopedDb } from '../db/scoped.ts';
import type { PreparedRecipe } from '../recipes/store.ts';

export interface ShoppingWeek {
  start: IsoDate;
  status: 'none' | 'proposta' | 'aprovada';
  list: { rev: number; generatedAt: string; weekChanged: boolean } | null;
}

export interface ShoppingItemBody {
  id: string;
  start: IsoDate | null;
  key: string;
  name: string;
  aisle: Aisle;
  unit: string;
  qty: number | null;
  packs: { size: number; count: number }[];
  cooked: boolean;
  check: boolean;
  origins: string[];
  uses: string[];
  checked: boolean;
  atHome: boolean;
}

export interface ShoppingBody {
  weeks: [ShoppingWeek, ShoppingWeek];
  items: ShoppingItemBody[];
  recipes: Record<string, string>;
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const order = (a: ListItem, b: ListItem): number =>
  cmp(a.start ?? '', b.start ?? '') ||
  AISLES.indexOf(a.aisle) - AISLES.indexOf(b.aisle) ||
  cmp(a.key, b.key) ||
  cmp(a.unit, b.unit) ||
  cmp(a.id, b.id);

function publicItem(i: ListItem): ShoppingItemBody {
  return {
    id: i.id,
    start: i.start,
    key: i.key,
    name: i.name,
    aisle: i.aisle,
    unit: i.unit,
    qty: i.qty,
    packs: i.packs.map((p) => ({ size: p.size, count: p.count })),
    cooked: i.cooked,
    check: i.check,
    origins: [...i.origins],
    uses: [...i.uses],
    checked: i.checked,
    atHome: i.atHome,
  };
}

/** Per start: `proposta` or `aprovada`; a week that is absent or fails to load reads as `none`. */
async function statusesOf(
  sdb: ScopedDb,
  starts: readonly IsoDate[],
  memberIds: readonly string[],
): Promise<Map<IsoDate, ShoppingWeek['status']>> {
  const rows = await sdb.shared.select('week_plan', {
    where: (t, o) => o.inArray(t.start, [...starts]),
  });
  const out = new Map<IsoDate, ShoppingWeek['status']>();
  for (const row of rows) {
    const loaded = loadWeekDoc(row.doc, memberIds);
    out.set(row.start, loaded.ok ? weekStatus(loaded.value, memberIds) : 'none');
  }
  return out;
}

export async function readShopping(
  sdb: ScopedDb,
  today: IsoDate,
  bank: ReadonlyMap<string, PreparedRecipe> = new Map(),
): Promise<ShoppingBody> {
  const thisWeek = weekStart(today);
  const starts = [thisWeek, addDays(thisWeek, 7)] as const;
  const members = await sdb.members();
  const memberIds = members.map((m) => m.id);
  const { lists, items } = await sdb.shopping.read();

  const statuses = await statusesOf(sdb, starts, memberIds);
  // A list never stamped (`''`) cannot tell; it reads as unchanged.
  const stamped = starts.filter((s) => lists.some((l) => l.start === s && l.sourceStamp !== ''));
  const current = await sdb.weekPlanning.stamps(stamped);
  const weeks = starts.map((start) => {
    const l = lists.find((x) => x.start === start);
    const weekChanged =
      l !== undefined && l.sourceStamp !== '' && current.get(start) !== l.sourceStamp;
    return {
      start,
      status: statuses.get(start) ?? 'none',
      list: l ? { rev: l.rev, generatedAt: l.generatedAt.toISOString(), weekChanged } : null,
    };
  }) as ShoppingBody['weeks'];

  const shown = items
    .filter((i) =>
      i.start === null
        ? !i.removed && !cartExpired(i, today)
        : !i.removed && (i.start === starts[0] || i.start === starts[1]),
    )
    .sort(order);

  const allIds = [...new Set(shown.flatMap((i) => i.uses))];
  const recipes: Record<string, string> = {};
  const ids: string[] = [];
  for (const id of allIds) {
    const bankId = bankIdOf(id);
    if (bankId === null) ids.push(id);
    else {
      const name = bank.get(bankId)?.content.name;
      if (typeof name === 'string') recipes[id] = name;
    }
  }
  const rows =
    ids.length === 0
      ? []
      : await sdb.shared.select('recipe', { where: (t, o) => o.inArray(t.id, ids) });
  for (const r of [...rows].sort((a, b) => cmp(a.id, b.id))) {
    const name = (r.content as Partial<RecipeContent>).name;
    if (typeof name === 'string') recipes[r.id] = name;
  }
  return { weeks, items: shown.map(publicItem), recipes };
}
