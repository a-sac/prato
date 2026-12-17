/**
 * Spec 032c contract (AC8 and privacy) on pglite with synthetic H1 (A owner, B partner): generation
 * reads each member's "Como sobras reaquecidas" and snapshots it in their own person doc; edit gates
 * read the snapshot; a cook's swap moves its leftovers, a leftover's swap detaches it; `cooksFor` is
 * always derived (a tampered stored one is a 500); a hidden lunch box is cut from B's `cooksFor`.
 */
import {
  cooksForOf,
  loadPersonWeekDoc,
  loadWeekDoc,
  type PersonWeekDoc,
  type WeekDoc,
} from '@prato/domain';
import { parseWeekBody } from '../../src/week/api.ts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb, type TestDb } from '../db/test/pglite.ts';
import { api, seedLinkedHouseholds, type Household } from '../http/test/api.ts';

// Wednesday 2026-03-04 in Lisbon: this week starts Monday 03-02.
const NOW = new Date('2026-03-04T10:00:00Z');
const THIS = '2026-03-02';
const WED_DINNER = '2026-03-04:dinner:shared:all';
// Next week has no past days, so every leftover's cook is in the stored week.
const NEXT = '2026-03-09';

let t: TestDb;
let hh: Household;

beforeEach(async () => {
  t = await createTestDb();
  hh = await seedLinkedHouseholds(t.db, { app: { clock: () => NOW, newSeed: () => 12345 } });
});
afterEach(async () => {
  await t.close();
});

type Who = 'a' | 'b';

const box = (date: string) => `${date}:lunch:lunchbox:${hh.ids.personA}`;
const idOf = (who: Who) => (who === 'a' ? hh.ids.personA : hh.ids.personB);
const otherOf = (who: Who): Who => (who === 'a' ? 'b' : 'a');

function recipe(name: string, over: Record<string, unknown> = {}) {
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
    ingredients: [{ key: 'arroz', name: 'Arroz cozido', qty: 200, unit: 'g' }],
    steps: ['Aquecer o arroz.'],
    ...over,
  };
}

async function addRecipe(content: unknown): Promise<string> {
  const res = await api(hh.h.app, 'POST', '/api/recipes', {
    cookie: hh.cookies.a,
    body: { content },
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

async function seedRecipes(): Promise<void> {
  for (const name of ['Arroz um', 'Arroz dois', 'Arroz três', 'Arroz quatro', 'Arroz cinco'])
    await addRecipe(recipe(name));
}

/** Dishes with peanuts in them (the stored week is planned from these only). */
async function seedPeanutRecipes(n: number): Promise<string[]> {
  const ids: string[] = [];
  for (let i = 1; i <= n; i += 1)
    ids.push(
      await addRecipe(
        recipe(`Caril de amendoim ${String(i)}`, {
          ingredients: [
            { key: 'arroz', name: 'Arroz cozido', qty: 200, unit: 'g' },
            { key: 'amendoim', name: 'Amendoim', qty: 30, unit: 'g', contains: ['peanuts'] },
          ],
        }),
      ),
    );
  return ids;
}

async function contextOps(ops: readonly Record<string, unknown>[]): Promise<void> {
  const res = await api(hh.h.app, 'POST', '/api/household/context/ops', {
    cookie: hh.cookies.a,
    body: { ops },
  });
  expect(res.status).toBe(200);
}

/** `who` (A by default) takes a lunch box every day: each one can reheat the previous shared dinner. */
async function lunchboxRoutine(who: Who = 'a'): Promise<void> {
  await contextOps(
    [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
      op: 'setPattern',
      memberId: idOf(who),
      weekday,
      meal: 'lunch',
      value: 'lunchbox',
    })),
  );
}

/** No cooking time on Wednesday dinner: it can only be a leftover. */
const noTimeWednesdayDinner = () =>
  contextOps([
    {
      op: 'setCooking',
      weekday: 2,
      meal: 'dinner',
      capacity: { cook: hh.ids.personA, minutes: 0 },
    },
  ]);

const setRhythm = (fridgeDays: number) =>
  contextOps([
    {
      op: 'setRhythm',
      rhythm: { kind: 'everyMeal', batchDays: [], fridgeDays, useFreezer: false },
    },
  ]);

async function allergy(who: Who, id: string): Promise<void> {
  const res = await api(hh.h.app, 'POST', '/api/me/food-prefs/ops', {
    cookie: hh.cookies[who],
    body: { ops: [{ op: 'setSensitivity', id, level: 'allergy' }] },
  });
  expect(res.status).toBe(200);
}

async function mealNamesOff(who: Who): Promise<void> {
  const res = await api(hh.h.app, 'PATCH', '/api/me/sharing', {
    cookie: hh.cookies[who],
    body: { personalMeals: false },
  });
  expect(res.status).toBe(200);
}

const setLeftovers = async (who: Who, eatsLeftovers: boolean) => {
  const res = await api(hh.h.app, 'PATCH', '/api/me/leftovers', {
    cookie: hh.cookies[who],
    body: { eatsLeftovers },
  });
  expect(res.status).toBe(200);
};

interface MealView {
  key: string;
  eaters: string[];
  recipeId?: string | null;
  leftoverOf?: string | null;
  cooksFor?: string[];
}
interface View {
  rev: number;
  meals: MealView[];
}
const viewOf = async (res: Response): Promise<View> => {
  const w = ((await res.json()) as { week: View | null }).week;
  if (!w) throw new Error('no week');
  return w;
};
const generate = async (who: Who = 'a', rev: number | null = null, start = THIS): Promise<View> => {
  const res = await api(hh.h.app, 'POST', `/api/weeks/${start}/generate`, {
    cookie: hh.cookies[who],
    body: { rev },
  });
  expect(res.status).toBe(201);
  return viewOf(res);
};
const get = (who: Who, start = THIS) =>
  api(hh.h.app, 'GET', `/api/weeks/${start}`, { cookie: hh.cookies[who] });
async function optionIds(who: Who, key: string, start = THIS): Promise<string[]> {
  const res = await api(
    hh.h.app,
    'GET',
    `/api/weeks/${start}/meals/${encodeURIComponent(key)}/options`,
    { cookie: hh.cookies[who] },
  );
  expect(res.status).toBe(200);
  return ((await res.json()) as { options: { id: string }[] }).options.map((o) => o.id);
}
const patch = (who: Who, key: string, recipeId: string, rev: number, start = THIS) =>
  api(hh.h.app, 'PATCH', `/api/weeks/${start}/meals/${encodeURIComponent(key)}`, {
    cookie: hh.cookies[who],
    body: { recipeId, rev },
  });

const memberIds = () => [hh.ids.personA, hh.ids.personB];
async function storedDoc(start = THIS): Promise<WeekDoc> {
  const [row] = await t.query<{ doc: unknown }>(
    `select doc from week_plan where start = '${start}'`,
  );
  const loaded = loadWeekDoc(row?.doc, memberIds());
  if (!loaded.ok) throw new Error('stored doc invalid');
  return loaded.value;
}
async function personDoc(id: string): Promise<PersonWeekDoc> {
  const [row] = await t.query<{ doc: unknown }>(
    `select doc from week_plan_person where person_id = '${id}'`,
  );
  const loaded = loadPersonWeekDoc(row?.doc, id, THIS);
  if (!loaded.ok) throw new Error('stored person doc invalid');
  return loaded.value;
}
const leftovers = (doc: WeekDoc) => doc.meals.filter((m) => m.leftoverOf !== null);
/** The week's cells and (032e) its meals ahead, which a cook of the week also covers. */
const withAhead = (doc: Pick<WeekDoc, 'meals' | 'ahead'>) => [...doc.meals, ...(doc.ahead ?? [])];
async function writeDoc(doc: WeekDoc, start = THIS): Promise<void> {
  await t.query(
    `update week_plan set doc = '${JSON.stringify(doc).replaceAll("'", "''")}' where start = '${start}'`,
  );
}

describe('AC8 generation and snapshot', () => {
  it('everyone accepting: lunch boxes reheat the previous dinner, cooksFor is derived, both docs snapshot true', async () => {
    await seedRecipes();
    await lunchboxRoutine();
    await generate();
    const doc = await storedDoc();
    const thu = doc.meals.find((m) => m.key === box('2026-03-05'));
    expect(thu?.leftoverOf).toBe(WED_DINNER);
    expect(thu?.why).toContain('leftover');
    expect(thu?.recipeId).toBe(doc.meals.find((m) => m.key === WED_DINNER)?.recipeId);
    expect(withAhead(doc).map((m) => m.cooksFor)).toEqual(cooksForOf(withAhead(doc)));
    expect((await personDoc(hh.ids.personA)).eatsLeftovers).toBe(true);
    expect((await personDoc(hh.ids.personB)).eatsLeftovers).toBe(true);
  });

  it('a member who declines is planned no leftover, and only their own doc says so', async () => {
    await seedRecipes();
    await lunchboxRoutine();
    await setLeftovers('a', false);
    await generate('b');
    const doc = await storedDoc();
    for (const m of leftovers(doc)) expect(m.eaters).not.toContain(hh.ids.personA);
    expect(doc.meals.find((m) => m.key === box('2026-03-05'))?.leftoverOf).toBeNull();
    expect((await personDoc(hh.ids.personA)).eatsLeftovers).toBe(false);
    expect((await personDoc(hh.ids.personB)).eatsLeftovers).toBe(true);
    // The preference reaches no week body, A's or B's.
    for (const who of ['a', 'b'] as const)
      expect(JSON.stringify(await (await get(who)).json())).not.toContain('eatsLeftovers');
  });

  it('a change in Eu after generation never blocks an edit of the stored week (snapshot)', async () => {
    await seedRecipes();
    await lunchboxRoutine();
    const w = await generate();
    expect(leftovers(await storedDoc()).length).toBeGreaterThan(0);
    await setLeftovers('a', false);
    // B swaps the shared dinner A's Thursday lunch box reheats: A's later "no" does not block it.
    const [pick] = await optionIds('b', WED_DINNER);
    if (pick === undefined) throw new Error('no option');
    const res = await patch('b', WED_DINNER, pick, w.rev);
    expect(res.status).toBe(200);
    const doc = await storedDoc();
    expect(doc.meals.find((m) => m.key === box('2026-03-05'))).toMatchObject({
      recipeId: pick,
      leftoverOf: WED_DINNER,
    });
    // The snapshot stays as generated; the next generation reads the new value.
    expect((await personDoc(hh.ids.personA)).eatsLeftovers).toBe(true);
    await generate('a', w.rev + 1);
    expect((await personDoc(hh.ids.personA)).eatsLeftovers).toBe(false);
    for (const m of leftovers(await storedDoc())) expect(m.eaters).not.toContain(hh.ids.personA);
  });
});

describe('032d view: rhythm snapshot and freezes flag for the labels', () => {
  it('the view carries the week snapshot rhythm and flags only freezes dishes', async () => {
    await seedRecipes();
    const freezing = await addRecipe(recipe('Arroz que congela', { tags: ['rice', 'freezes'] }));
    await lunchboxRoutine();
    await setRhythm(2);
    await generate();
    const w = (await (await get('a')).json()) as {
      week: {
        leftoverRhythm?: unknown;
        recipes: Record<string, { freezes?: boolean }>;
        meals: MealView[];
      };
    };
    expect(w.week.leftoverRhythm).toEqual({ fridgeDays: 2, useFreezer: false });
    for (const [id, r] of Object.entries(w.week.recipes))
      expect(r.freezes === true).toBe(id === freezing);
    // The client parser accepts exactly this body.
    const parsed = parseWeekBody(w);
    expect(parsed?.leftoverRhythm).toEqual({ fridgeDays: 2, useFreezer: false });
  });
});

describe('AC8 swap of cooks and leftovers', () => {
  it('swapping a cook moves its leftovers; the stored cooksFor is recomputed', async () => {
    await seedRecipes();
    await lunchboxRoutine();
    const w = await generate();
    const before = await storedDoc();
    const group = before.meals.find((m) => m.key === WED_DINNER)?.cooksFor ?? [];
    expect(group.length).toBeGreaterThan(1);
    const [pick] = await optionIds('a', WED_DINNER);
    if (pick === undefined) throw new Error('no option');
    expect((await patch('a', WED_DINNER, pick, w.rev)).status).toBe(200);
    const doc = await storedDoc();
    for (const k of group) expect(doc.meals.find((m) => m.key === k)?.recipeId).toBe(pick);
    expect(doc.meals.find((m) => m.key === WED_DINNER)?.cooksFor).toEqual(group);
    expect(withAhead(doc).map((m) => m.cooksFor)).toEqual(cooksForOf(withAhead(doc)));
  });

  it('swapping a leftover lunch box detaches it into a fresh cook', async () => {
    await seedRecipes();
    await lunchboxRoutine();
    const w = await generate();
    const key = box('2026-03-05');
    const [pick] = await optionIds('a', key);
    if (pick === undefined) throw new Error('no option');
    const res = await patch('a', key, pick, w.rev);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { undo: boolean }).undo).toBe(false);
    const doc = await storedDoc();
    expect(doc.meals.find((m) => m.key === key)).toMatchObject({
      recipeId: pick,
      leftoverOf: null,
      cooksFor: [key],
    });
    expect(doc.meals.find((m) => m.key === WED_DINNER)?.cooksFor).not.toContain(key);
  });

  it('another cell’s swap keeps a stored leftover (the whole stored week is re-gated)', async () => {
    await seedRecipes();
    await lunchboxRoutine();
    const w = await generate();
    const other = '2026-03-06:dinner:shared:all';
    const keep = leftovers(await storedDoc()).filter(
      (m) => m.leftoverOf !== other && m.key !== other,
    );
    expect(keep.length).toBeGreaterThan(0);
    const [pick] = await optionIds('a', other);
    if (pick === undefined) throw new Error('no option');
    expect((await patch('a', other, pick, w.rev)).status).toBe(200);
    const doc = await storedDoc();
    for (const m of keep)
      expect(doc.meals.find((x) => x.key === m.key)).toMatchObject({
        leftoverOf: m.leftoverOf,
        recipeId: m.recipeId,
      });
  });
});

describe('AC8 cooksFor is never trusted', () => {
  it('a tampered stored cooksFor is a 500 week_doc_invalid, logged as codes only', async () => {
    await seedRecipes();
    await lunchboxRoutine();
    await generate();
    const doc = await storedDoc();
    await writeDoc({
      ...doc,
      meals: doc.meals.map((m) => (m.key === WED_DINNER ? { ...m, cooksFor: [WED_DINNER] } : m)),
    });
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    for (const who of ['a', 'b'] as const) {
      const res = await get(who);
      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({ error: 'internal' });
    }
    const lines = err.mock.calls.map((x) => String(x[0]));
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.every((l) => l.startsWith('week_doc_invalid'))).toBe(true);
    expect(lines.join()).toContain('badKey');
  });
});

describe('privacy: per-viewer cooksFor', () => {
  it("with A's meal names off, B's cooksFor never names A's lunch boxes; A sees them", async () => {
    await seedRecipes();
    await lunchboxRoutine();
    await mealNamesOff('a');
    await generate();
    const boxes = (await storedDoc()).meals
      .filter((m) => m.kind === 'lunchbox' && m.leftoverOf !== null)
      .map((m) => m.key);
    expect(boxes.length).toBeGreaterThan(0);
    const bView = await viewOf(await get('b'));
    for (const m of bView.meals) for (const k of m.cooksFor ?? []) expect(boxes).not.toContain(k);
    const aView = await viewOf(await get('a'));
    expect(aView.meals.find((m) => m.key === WED_DINNER)?.cooksFor).toContain(box('2026-03-05'));
  });
});

describe('BLOCKING AC (032a S4, ADR-110): after a new allergy, each member swaps every stored offender out', () => {
  for (const who of ['a', 'b'] as const)
    it(`${who.toUpperCase()} as the affected member: every cook offers only safe dishes and its whole group follows`, async () => {
      const peanut = await seedPeanutRecipes(6);
      await lunchboxRoutine();
      await noTimeWednesdayDinner();
      let rev = (await generate('a', null, NEXT)).rev;
      const generated = await storedDoc(NEXT);
      const noTime = leftovers(generated).filter((m) => m.minutes === 0 && m.kind === 'shared');
      expect(noTime.map((m) => m.key)).toContain('2026-03-11:dinner:shared:all');
      expect(leftovers(generated).some((m) => m.kind === 'lunchbox')).toBe(true);
      // Every household dish is a peanut one (027f may add up to 2 "Ideias de receitas" bank dishes).
      const household = generated.meals.filter(
        (m) => m.recipeId !== null && !m.recipeId.startsWith('bank:'),
      );
      expect(household.length).toBeGreaterThan(0);
      for (const m of household) expect(peanut).toContain(m.recipeId);

      const safe: string[] = [];
      for (const name of [
        'Arroz seguro um',
        'Arroz seguro dois',
        'Arroz seguro três',
        'Arroz seguro quatro',
      ])
        safe.push(await addRecipe(recipe(name)));
      await allergy(who, 'peanuts');

      const me = idOf(who);
      const cooks = generated.meals.filter(
        (m) => m.leftoverOf === null && m.recipeId !== null && m.eaters.includes(me),
      );
      expect(cooks.some((m) => m.cooksFor.length > 1)).toBe(true);
      for (const cook of cooks) {
        const options = await optionIds(who, cook.key, NEXT);
        expect(options.length).toBeGreaterThan(0);
        for (const id of options) expect(safe).toContain(id);

        const before = await storedDoc(NEXT);
        const other = peanut.find((id) => id !== cook.recipeId) ?? '';
        const refused = await patch(who, cook.key, other, rev, NEXT);
        expect(refused.status).toBe(409);
        expect(await refused.json()).toEqual({ code: 'NOT_AN_OPTION' });
        expect(await storedDoc(NEXT)).toEqual(before);

        const group = before.meals.find((m) => m.key === cook.key)?.cooksFor ?? [];
        const [pick] = options;
        if (pick === undefined) throw new Error('no option');
        const res = await patch(who, cook.key, pick, rev, NEXT);
        expect(res.status).toBe(200);
        rev = ((await res.json()) as { week: { rev: number } }).week.rev;
        const after = await storedDoc(NEXT);
        for (const key of group) {
          const was = withAhead(before).find((m) => m.key === key);
          expect(withAhead(after).find((m) => m.key === key)).toMatchObject({
            recipeId: pick,
            leftoverOf: was?.leftoverOf ?? null,
          });
        }
        expect(after.meals.find((m) => m.key === cook.key)?.cooksFor).toEqual(group);
      }
      // The no-time dinner and the lunch boxes followed their cooks: every cell the member eats
      // now holds a safe dish, so no offender is left.
      const final = await storedDoc(NEXT);
      const mine = final.meals.filter((m) => m.eaters.includes(me) && m.recipeId !== null);
      expect(mine.length).toBeGreaterThan(0);
      for (const m of mine) expect(safe, m.key).toContain(m.recipeId);
      for (const m of noTime)
        expect(final.meals.find((x) => x.key === m.key)?.leftoverOf).toBe(m.leftoverOf);
    });
});

describe('leftover rhythm snapshot (032c S2)', () => {
  it('generated with 2 fridge days, lowered to 1, then an allergy: the cook still offers safe dishes and the group swap succeeds', async () => {
    const peanut = await seedPeanutRecipes(4);
    await setRhythm(2);
    // Tuesday lunch and dinner and Wednesday lunch out, Wednesday dinner with no time: Wednesday
    // dinner can only be Monday dinner's leftover, 2 days old.
    const ops: Record<string, unknown>[] = [];
    for (const memberId of [hh.ids.personA, hh.ids.personB]) {
      ops.push({ op: 'setPattern', memberId, weekday: 1, meal: 'lunch', value: 'out' });
      ops.push({ op: 'setPattern', memberId, weekday: 1, meal: 'dinner', value: 'out' });
      ops.push({ op: 'setPattern', memberId, weekday: 2, meal: 'lunch', value: 'out' });
    }
    await contextOps(ops);
    await noTimeWednesdayDinner();
    const w = await generate('a', null, NEXT);
    const doc = await storedDoc(NEXT);
    const MON_DINNER = '2026-03-09:dinner:shared:all';
    const WED = '2026-03-11:dinner:shared:all';
    expect(doc.meals.find((m) => m.key === WED)?.leftoverOf).toBe(MON_DINNER);
    expect(doc.leftoverRhythm).toEqual({ fridgeDays: 2, useFreezer: false });
    expect(((await (await get('a', NEXT)).json()) as { week: { drift: boolean } }).week.drift).toBe(
      false,
    );

    await setRhythm(1);
    // The week is now drift (regenerate is offered), but it stays editable.
    for (const who of ['a', 'b'] as const)
      expect(
        ((await (await get(who, NEXT)).json()) as { week: { drift: boolean } }).week.drift,
      ).toBe(true);
    const safe = [
      await addRecipe(recipe('Arroz seguro um')),
      await addRecipe(recipe('Arroz seguro dois')),
    ];
    await allergy('b', 'peanuts');
    const options = await optionIds('b', MON_DINNER, NEXT);
    expect(options.length).toBeGreaterThan(0);
    for (const id of options) expect(safe).toContain(id);
    const [pick] = options;
    if (pick === undefined) throw new Error('no option');
    const res = await patch('b', MON_DINNER, pick, w.rev, NEXT);
    expect(res.status).toBe(200);
    const after = await storedDoc(NEXT);
    expect(after.meals.find((m) => m.key === WED)).toMatchObject({
      recipeId: pick,
      leftoverOf: MON_DINNER,
    });
    expect(after.leftoverRhythm).toEqual({ fridgeDays: 2, useFreezer: false });
    expect(peanut).not.toContain(pick);
  });

  it('an old stored week without the snapshot uses the current rhythm and never drifts on it', async () => {
    await seedRecipes();
    await lunchboxRoutine();
    await generate();
    const { leftoverRhythm, ...old } = await storedDoc();
    expect(leftoverRhythm).toBeDefined();
    await writeDoc(old);
    await setRhythm(1);
    const res = await get('a');
    expect(res.status).toBe(200);
    expect(((await res.json()) as { week: { drift: boolean } }).week.drift).toBe(false);
  });

  it('a malformed stored snapshot fails closed (500, codes only)', async () => {
    await seedRecipes();
    await generate();
    const doc = await storedDoc();
    await writeDoc({ ...doc, leftoverRhythm: { fridgeDays: 9, useFreezer: false } });
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const res = await get('a');
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'internal' });
    expect(err.mock.calls.map((x) => String(x[0])).join()).toContain('outOfBounds');
  });
});

describe('privacy twins (032c S4): a hidden leftover leaves no trace in the other member’s view or refusal', () => {
  for (const owner of ['a', 'b'] as const) {
    const viewer = otherOf(owner);
    it(`${owner.toUpperCase()}'s hidden lunch box from ${viewer.toUpperCase()}: view bytes and PATCH refusal are identical`, async () => {
      await seedRecipes();
      await lunchboxRoutine(owner);
      await mealNamesOff(owner);
      const w = await generate('a', null, NEXT);
      const doc = await storedDoc(NEXT);
      const lunchbox = (d: string) => `${d}:lunch:lunchbox:${idOf(owner)}`;
      const hidden = doc.meals.find((m) => m.key === lunchbox('2026-03-12'));
      const cook = '2026-03-11:dinner:shared:all';
      expect(hidden?.leftoverOf).toBe(cook);

      const observe = async () => {
        const view = await (await get(viewer, NEXT)).text();
        const current = (await storedDoc(NEXT)).meals.find((m) => m.key === cook)?.recipeId ?? '';
        const refused = await patch(viewer, cook, current, w.rev, NEXT);
        expect(refused.status).toBe(409);
        return { view, refusal: await refused.text() };
      };
      const withLeftover = await observe();

      // Twin: the owner's lunch box is a fresh, different dish (so the cook covers only itself).
      const other = doc.meals.find(
        (m) =>
          m.recipeId !== null && !m.recipeId.startsWith('bank:') && m.recipeId !== hidden?.recipeId,
      )?.recipeId;
      if (!other) throw new Error('no other dish');
      const meals = doc.meals.map((m) =>
        m.key === hidden?.key
          ? { ...m, recipeId: other, leftoverOf: null, why: ['known' as const] }
          : m,
      );
      const covers = cooksForOf([...meals, ...(doc.ahead ?? [])]);
      await writeDoc(
        { ...doc, meals: meals.map((m, i) => ({ ...m, cooksFor: [...(covers[i] ?? [])] })) },
        NEXT,
      );
      expect((await storedDoc(NEXT)).meals.find((m) => m.key === cook)?.cooksFor).toEqual([cook]);
      const fresh = await observe();

      expect(fresh.view).toBe(withLeftover.view);
      expect(fresh.refusal).toBe(withLeftover.refusal);
      // The owner sees the difference in their own view.
      expect(
        (await viewOf(await get(owner, NEXT))).meals.find((m) => m.key === cook)?.cooksFor,
      ).toEqual([cook]);
    });
  }
});
