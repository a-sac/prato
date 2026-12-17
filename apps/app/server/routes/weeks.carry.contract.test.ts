/**
 * Spec 032e contract (AC10) on pglite with synthetic H1 (A owner, B partner): a Sunday batch covers
 * next Monday to Wednesday (`WeekDoc.ahead`), the cook's week buys them, next week takes them over
 * as fixed leftovers resolved through its `carryIn` snapshot and does not buy them again, and a
 * change to the week before shows as `carryDrift` until next week is generated again.
 */
import { cooksForOf, loadWeekDoc, type WeekDoc } from '@prato/domain';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../db/test/pglite.ts';
import { api, seedLinkedHouseholds, type Household } from '../http/test/api.ts';

// Monday 2026-03-02 in Lisbon: this week has no past day.
const NOW = new Date('2026-03-02T08:00:00Z');
const THIS = '2026-03-02';
const NEXT = '2026-03-09';
const SUN_DINNER = '2026-03-08:dinner:shared:all';
const SUN_LUNCH = '2026-03-08:lunch:shared:all';

let t: TestDb;
let hh: Household;

beforeEach(async () => {
  t = await createTestDb();
  hh = await seedLinkedHouseholds(t.db, { app: { clock: () => NOW, newSeed: () => 4242 } });
}, 120_000);
afterEach(async () => {
  await t.close();
});

type Who = 'a' | 'b';

function recipe(name: string) {
  return {
    v: 1,
    name,
    servings: 2,
    meals: ['lunch', 'dinner'],
    totalMinutes: 20,
    activeMinutes: 10,
    effort: 'easy',
    equipment: [],
    protein: 'none',
    tags: ['rice', 'packable'],
    ingredients: [{ key: 'arroz', name: 'Arroz cozido', qty: 200, unit: 'g', contains: [] }],
    steps: ['Aquecer o arroz.'],
  };
}

async function seedRecipes(): Promise<void> {
  for (const name of ['Arroz um', 'Arroz dois', 'Arroz três', 'Arroz quatro', 'Arroz cinco']) {
    const res = await api(hh.h.app, 'POST', '/api/recipes', {
      cookie: hh.cookies.a,
      body: { content: recipe(name) },
    });
    expect(res.status).toBe(201);
  }
}

/** Batch cooking on Sunday with 3 fridge days. */
async function sundayBatch(): Promise<void> {
  const res = await api(hh.h.app, 'POST', '/api/household/context/ops', {
    cookie: hh.cookies.a,
    body: {
      ops: [
        {
          op: 'setRhythm',
          rhythm: { kind: 'batch', batchDays: [6], fridgeDays: 3, useFreezer: false },
        },
      ],
    },
  });
  expect(res.status).toBe(200);
}

interface View {
  rev: number;
  drift: boolean;
  carryDrift: boolean;
  meals: { key: string; leftoverOf?: string | null; cooksFor?: string[] }[];
  carried?: unknown[];
}
const view = async (res: Response): Promise<View> => {
  const w = ((await res.json()) as { week: View | null }).week;
  if (!w) throw new Error('no week');
  return w;
};
const generate = async (start: string, rev: number | null, who: Who = 'a'): Promise<View> => {
  const res = await api(hh.h.app, 'POST', `/api/weeks/${start}/generate`, {
    cookie: hh.cookies[who],
    body: { rev },
  });
  expect(res.status).toBe(201);
  return view(res);
};
const get = async (start: string, who: Who = 'a') =>
  view(await api(hh.h.app, 'GET', `/api/weeks/${start}`, { cookie: hh.cookies[who] }));

async function storedDoc(start: string): Promise<WeekDoc> {
  const [row] = await t.query<{ doc: unknown }>(
    `select doc from week_plan where start = '${start}'`,
  );
  const loaded = loadWeekDoc(row?.doc, [hh.ids.personA, hh.ids.personB]);
  if (!loaded.ok) throw new Error(`stored doc invalid ${JSON.stringify(loaded.issues)}`);
  return loaded.value;
}
async function writeDoc(start: string, doc: WeekDoc): Promise<void> {
  await t.query(
    `update week_plan set doc = '${JSON.stringify(doc).replaceAll("'", "''")}'::jsonb, rev = rev + 1
     where start = '${start}'`,
  );
}

/** Total quantity of the generated meal lines of the week's list. */
async function listQty(start: string): Promise<number> {
  const rev = await listRev(start);
  const gen = await api(hh.h.app, 'POST', `/api/shopping/${start}/generate`, {
    cookie: hh.cookies.a,
    body: { rev },
  });
  expect(gen.status).toBe(200);
  const body = (await (
    await api(hh.h.app, 'GET', '/api/shopping', { cookie: hh.cookies.a })
  ).json()) as {
    items: { start: string | null; qty: number | null; origins: string[] }[];
  };
  return body.items
    .filter((i) => i.start === start && i.origins.includes('meal'))
    .reduce((s, i) => s + (i.qty ?? 0), 0);
}
async function listRev(start: string): Promise<number | null> {
  const [row] = await t.query<{ rev: number }>(
    `select rev from shopping_list where start = '${start}'`,
  );
  return row?.rev ?? null;
}

describe('032e AC10 a Sunday batch covers next Monday to Wednesday', () => {
  it('W stores the meals ahead, the Sunday cooks cover them, and the doc loads', async () => {
    await seedRecipes();
    await sundayBatch();
    await generate(THIS, null);
    const doc = await storedDoc(THIS);
    const ahead = doc.ahead ?? [];
    expect(ahead.length).toBeGreaterThan(0);
    for (const m of ahead) {
      expect(['2026-03-09', '2026-03-10', '2026-03-11']).toContain(m.date);
      expect([SUN_LUNCH, SUN_DINNER]).toContain(m.leftoverOf);
    }
    const all = [...doc.meals, ...ahead];
    expect(all.map((m) => m.cooksFor)).toEqual(cooksForOf(all));
    // The view shows the Sunday cook covering next week's meals; no drift on either week.
    const w = await get(THIS);
    const sunday = w.meals.find((m) => m.key === SUN_DINNER);
    expect(sunday?.cooksFor?.some((k) => k.startsWith('2026-03-1'))).toBe(true);
    expect(w.carryDrift).toBe(false);
  });

  it('W’s list buys the meals ahead; W+1’s list does not buy them again', async () => {
    await seedRecipes();
    await sundayBatch();
    const w = await generate(THIS, null);
    const withAhead = await listQty(THIS);
    // Twin: the same week without its meals ahead buys less.
    const doc = await storedDoc(THIS);
    const ahead = new Set((doc.ahead ?? []).map((m) => m.key));
    const covers = cooksForOf(doc.meals);
    const bare: WeekDoc = {
      ...doc,
      meals: doc.meals.map((m, i) => ({ ...m, cooksFor: [...(covers[i] ?? [m.key])] })),
      servings: doc.servings.filter((s) => !ahead.has(s.mealKey)),
    };
    delete (bare as { ahead?: unknown }).ahead;
    await writeDoc(THIS, bare);
    expect(await listQty(THIS)).toBeLessThan(withAhead);
    await writeDoc(THIS, doc);
    expect(w.rev).toBe(1);

    const next = await generate(NEXT, null);
    const nextDoc = await storedDoc(NEXT);
    const carried = nextDoc.meals.filter(
      (m) => m.leftoverOf !== null && (nextDoc.carryIn ?? []).some((c) => c.key === m.leftoverOf),
    );
    expect(carried.map((m) => m.key).sort()).toEqual([...ahead].sort());
    expect(next.carryDrift).toBe(false);
    // The body names each carried leftover's origin by key, date and meal only (labels).
    const roots = [...new Set(carried.map((m) => m.leftoverOf))].sort();
    expect(next.carried?.map((r) => (r as { key: string }).key)).toEqual(roots);
    for (const r of next.carried ?? [])
      expect(Object.keys(r as object).sort()).toEqual(['date', 'key', 'meal']);
    expect((await get(THIS)).carried).toBeUndefined();
    const carriedQty = await listQty(NEXT);
    // Twin: the same meals cooked fresh in W+1 would be bought there.
    const fresh: WeekDoc = {
      ...nextDoc,
      meals: nextDoc.meals.map((m) =>
        carried.includes(m) ? { ...m, leftoverOf: null, cooksFor: [m.key], why: ['known'] } : m,
      ),
    };
    delete (fresh as { carryIn?: unknown }).carryIn;
    await writeDoc(NEXT, fresh);
    expect(await listQty(NEXT)).toBeGreaterThan(carriedQty);
  });

  it('carryDrift: W generated again after W+1 shows on W+1 until W+1 is generated again', async () => {
    await seedRecipes();
    await sundayBatch();
    await generate(THIS, null);
    const next = await generate(NEXT, null);
    expect(next.carryDrift).toBe(false);
    // W's meals ahead change (a different dish on Sunday): W+1 drifts, for both members.
    const doc = await storedDoc(THIS);
    const other = doc.meals.find(
      (m) =>
        m.recipeId !== null && m.recipeId !== doc.meals.find((x) => x.key === SUN_DINNER)?.recipeId,
    )?.recipeId;
    if (!other) throw new Error('fixture');
    await writeDoc(THIS, {
      ...doc,
      meals: doc.meals.map((m) =>
        m.key === SUN_DINNER || m.leftoverOf === SUN_DINNER ? { ...m, recipeId: other } : m,
      ),
      ahead: (doc.ahead ?? []).map((m) =>
        m.leftoverOf === SUN_DINNER ? { ...m, recipeId: other } : m,
      ),
    });
    expect((await get(NEXT)).carryDrift).toBe(true);
    expect((await get(NEXT, 'b')).carryDrift).toBe(true);
    expect((await get(NEXT)).drift).toBe(false);
    const again = await generate(NEXT, next.rev);
    expect(again.carryDrift).toBe(false);
  });

  it('an archived recipe of a cook with meals ahead never blocks W+1: those are cooked fresh', async () => {
    await seedRecipes();
    await sundayBatch();
    await generate(THIS, null);
    const doc = await storedDoc(THIS);
    const gone = [...new Set((doc.ahead ?? []).flatMap((m) => (m.recipeId ? [m.recipeId] : [])))];
    expect(gone.length).toBeGreaterThan(0);
    for (const id of gone) {
      const res = await api(hh.h.app, 'DELETE', `/api/recipes/${id}`, { cookie: hh.cookies.b });
      expect(res.status).toBe(204);
    }
    const next = await generate(NEXT, null);
    const nextDoc = await storedDoc(NEXT);
    const roots = new Set((doc.ahead ?? []).map((m) => m.leftoverOf));
    expect(nextDoc.meals.filter((m) => m.leftoverOf !== null && roots.has(m.leftoverOf))).toEqual(
      [],
    );
    expect(nextDoc.meals.some((m) => m.recipeId !== null && gone.includes(m.recipeId))).toBe(false);
    // W did not change: no drift for either member.
    expect(next.carryDrift).toBe(false);
    expect((await get(NEXT, 'b')).carryDrift).toBe(false);
  });

  it('generate reads the household context once to plan across weeks (032e review)', async () => {
    // A fresh world whose database counts the statements reading the household context.
    await t.close();
    let reads: string[] | null = null;
    t = await createTestDb({
      onQuery: (sql) => {
        if (sql.includes('"household_context"')) reads?.push(sql);
      },
    });
    hh = await seedLinkedHouseholds(t.db, { app: { clock: () => NOW, newSeed: () => 4242 } });
    await seedRecipes();
    await sundayBatch();
    await generate(THIS, null);
    reads = [];
    const next = await generate(NEXT, null);
    const counted = reads.length;
    reads = null;
    // One read plans the week and the days ahead; one more builds the returned view.
    expect(counted).toBe(2);
    // The same week as ever: the meals ahead of the week before are carried over.
    const carried = (await storedDoc(NEXT)).meals.filter((m) =>
      m.leftoverOf?.startsWith('2026-03-08'),
    );
    expect(carried.length).toBeGreaterThan(0);
    expect(next.carryDrift).toBe(false);
  });

  it('a week before that is absent or unreadable carries nothing', async () => {
    await seedRecipes();
    await sundayBatch();
    const next = await generate(NEXT, null);
    expect(next.carryDrift).toBe(false);
    expect((await storedDoc(NEXT)).carryIn).toBeUndefined();
    // W generated afterwards plans meals ahead: W+1 now drifts.
    await generate(THIS, null);
    expect((await get(NEXT)).carryDrift).toBe(true);
    await t.query(`update week_plan set doc = '{"v":99}'::jsonb where start = '${THIS}'`);
    const again = await generate(NEXT, (await get(NEXT)).rev);
    expect(again.carryDrift).toBe(false);
  });
});

describe('privacy twins (032e review, ADR-110): a hidden carried leftover never moves the other member’s week', () => {
  const idOf = (who: Who) => (who === 'a' ? hh.ids.personA : hh.ids.personB);
  const PROTEINS = ['fish', 'fish', 'fish', 'poultry', 'poultry'] as const;

  /** Dishes of two proteins, so one protein a day links the owner's box to a shared meal. */
  async function seedProteinRecipes(): Promise<void> {
    const names = ['Arroz um', 'Arroz dois', 'Arroz três', 'Arroz quatro', 'Arroz cinco'];
    for (const [i, name] of names.entries()) {
      const res = await api(hh.h.app, 'POST', '/api/recipes', {
        cookie: hh.cookies.a,
        body: { content: { ...recipe(name), protein: PROTEINS[i] } },
      });
      expect(res.status).toBe(201);
    }
  }
  async function ownerSetup(owner: Who): Promise<void> {
    const ops = await api(hh.h.app, 'POST', '/api/household/context/ops', {
      cookie: hh.cookies.a,
      body: {
        ops: [
          { op: 'setPattern', memberId: idOf(owner), weekday: 0, meal: 'lunch', value: 'lunchbox' },
        ],
      },
    });
    expect(ops.status).toBe(200);
    const sharing = await api(hh.h.app, 'PATCH', '/api/me/sharing', {
      cookie: hh.cookies[owner],
      body: { personalMeals: false },
    });
    expect(sharing.status).toBe(200);
  }

  for (const owner of ['a', 'b'] as const) {
    const viewer: Who = owner === 'a' ? 'b' : 'a';
    it(`${owner.toUpperCase()}'s carried lunch box present or absent: ${viewer.toUpperCase()}'s generate and GET bytes are identical`, async () => {
      await seedProteinRecipes();
      await sundayBatch();
      await ownerSetup(owner);
      await generate(THIS, null);
      const doc = await storedDoc(THIS);
      const BOX = `${NEXT}:lunch:lunchbox:${idOf(owner)}`;
      const box = (doc.ahead ?? []).find((m) => m.key === BOX);
      if (!box?.leftoverOf) throw new Error('fixture: the owner’s Monday box is not a meal ahead');

      // The week before with only the owner's box ahead, or nothing ahead (the shared Monday cells
      // of next week are then cooked fresh, next to the box).
      const weekBefore = (ahead: WeekDoc['ahead']): WeekDoc => {
        const keep = new Set([...doc.meals, ...(ahead ?? [])].map((m) => m.key));
        const all = [...doc.meals, ...(ahead ?? [])];
        const covers = cooksForOf(all);
        const out: WeekDoc = {
          ...doc,
          meals: doc.meals.map((m, i) => ({ ...m, cooksFor: [...(covers[i] ?? [m.key])] })),
          servings: doc.servings.filter((s) => keep.has(s.mealKey)),
          ...(ahead && ahead.length > 0
            ? {
                ahead: ahead.map((m, i) => ({
                  ...m,
                  cooksFor: [...(covers[doc.meals.length + i] ?? [])],
                })),
              }
            : {}),
        };
        if (!ahead || ahead.length === 0) delete (out as { ahead?: unknown }).ahead;
        return out;
      };
      const observe = async (before: WeekDoc) => {
        await writeDoc(THIS, before);
        await t.query(`delete from week_plan where start = '${NEXT}'`);
        const gen = await api(hh.h.app, 'POST', `/api/weeks/${NEXT}/generate`, {
          cookie: hh.cookies[viewer],
          body: { rev: null },
        });
        expect(gen.status).toBe(201);
        const generated = await gen.text();
        const got = await (
          await api(hh.h.app, 'GET', `/api/weeks/${NEXT}`, { cookie: hh.cookies[viewer] })
        ).text();
        return { generated, got, next: await storedDoc(NEXT) };
      };

      const present = await observe(weekBefore([box]));
      expect(present.next.meals.find((m) => m.key === BOX)?.leftoverOf).toBe(box.leftoverOf);
      const absent = await observe(weekBefore(undefined));
      expect(absent.next.meals.find((m) => m.key === BOX)?.leftoverOf).not.toBe(box.leftoverOf);

      expect(absent.generated).toBe(present.generated);
      expect(absent.got).toBe(present.got);
    });
  }
});
