/**
 * Spec 028b AC7 contract: the planner reads each member's own `food_prefs` row through
 * `sdb.weekPlanning.constraints()` and builds their `Eater` with `eaterFromPrefs`. PGlite with
 * synthetic H1 (A owner, B partner); synthetic recipes only. Covers the hard exclusions and the
 * weekly cap on A's cells, B's single-eater cells, the fail-closed path for an invalid stored doc
 * (generate and swap), the bank alias of a `pass`, and twin runs that give B identical weeks.
 */
import {
  bankRef,
  checkAll,
  defaultEater,
  forCheck,
  isWeekValid,
  type FoodPrefsOp,
  type generateWeek,
  loadPersonWeekDoc,
  loadWeekDoc,
  type PersonWeekDoc,
  type PlannerInput,
  type WeekDoc,
} from '@prato/domain';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SYNTHETIC_PLAN } from '../../../../packages/domain/test/arbitraries/plan-rules.ts';
import { scopedDb } from '../db/scoped.ts';
import { StoredWeekInvalid } from '../db/weeks.ts';
import { seedActivePlan } from '../db/test/plan-rules.ts';
import { createTestDb, type TestDb } from '../db/test/pglite.ts';
import { scopeForPerson } from '../db/test/scope.ts';
import { foodReference } from '../foods/catalog.ts';
import { api, type Household, seedLinkedHouseholds } from '../http/test/api.ts';
import { prepareRecipe, type PreparedRecipe } from '../recipes/store.ts';

/** The `PlannerInput` of the last generate, so the stored week can be re-judged with `checkAll`. */
const planned = vi.hoisted(() => ({
  input: null as PlannerInput | null,
  /** The `person` (prefs) argument of each `planFitsOf` call, by viewer. */
  fitsPrefs: [] as { viewer: string; person: unknown }[],
}));
vi.mock('@prato/domain', async (importOriginal) => {
  const d = await importOriginal<typeof import('@prato/domain')>();
  return {
    ...d,
    generateWeek: (input: PlannerInput): ReturnType<typeof generateWeek> => {
      planned.input = input;
      return d.generateWeek(input);
    },
    planFitsOf: (...args: Parameters<typeof d.planFitsOf>): ReturnType<typeof d.planFitsOf> => {
      planned.fitsPrefs.push({ viewer: args[0], person: args[7] });
      return d.planFitsOf(...args);
    },
  };
});

// Wednesday 2026-03-04 in Lisbon: next week starts Monday 03-09 (no past days).
const NOW = new Date('2026-03-04T10:00:00Z');
const NEXT = '2026-03-09';

let t: TestDb;
let hh: Household;

beforeEach(async () => {
  planned.input = null;
  planned.fitsPrefs = [];
  t = await createTestDb();
  hh = await seedLinkedHouseholds(t.db, { app: { clock: () => NOW, newSeed: () => 4242 } });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await t.close();
});

type Who = 'a' | 'b';
const cookie = (who: Who) => hh.cookies[who];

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
const withIngredient = (ing: Record<string, unknown>) => ({
  ingredients: [{ key: 'arroz', name: 'Arroz cozido', qty: 200, unit: 'g' }, ing],
});

interface Seeded {
  peanut: string;
  tomato: string;
  milk: string[];
}

async function addRecipe(content: unknown): Promise<string> {
  const res = await api(hh.h.app, 'POST', '/api/recipes', {
    cookie: cookie('a'),
    body: { content },
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

async function seedRecipes(): Promise<Seeded> {
  for (const name of ['Arroz um', 'Arroz dois', 'Arroz três', 'Arroz quatro', 'Arroz cinco'])
    await addRecipe(recipe(name));
  await addRecipe(recipe('Torrada', { meals: ['lunch'], tags: ['breakfast', 'snack'] }));
  // The quickest dish, so it ranks first among equals in swap options (deterministic under the
  // 8-option cap, whatever order the random ids fall in).
  const peanut = await addRecipe(
    recipe('Caril de amendoim', {
      totalMinutes: 10,
      activeMinutes: 5,
      ...withIngredient({
        key: 'amendoim',
        name: 'Amendoim',
        qty: 30,
        unit: 'g',
        contains: ['peanuts'],
      }),
    }),
  );
  const tomato = await addRecipe(
    recipe(
      'Arroz de tomate',
      withIngredient({ key: 'tomate', name: 'Tomate', qty: 100, unit: 'g', foodId: 'tomate' }),
    ),
  );
  const milk: string[] = [];
  for (const name of ['Arroz doce um', 'Arroz doce dois', 'Arroz doce três'])
    milk.push(
      await addRecipe(
        recipe(
          name,
          withIngredient({ key: 'leite', name: 'Leite', qty: 100, unit: 'ml', contains: ['milk'] }),
        ),
      ),
    );
  return { peanut, tomato, milk };
}

const A_OPS: FoodPrefsOp[] = [
  { op: 'setSensitivity', id: 'peanuts', level: 'allergy' },
  { op: 'setSensitivity', id: 'lactose', level: 'smallOk' },
  { op: 'setSmallOkCap', cap: 1 },
  { op: 'setExcludedFood', foodId: 'tomate', excluded: true },
];

async function prefsOps(who: Who, ops: readonly FoodPrefsOp[]) {
  const res = await api(hh.h.app, 'POST', '/api/me/food-prefs/ops', {
    cookie: cookie(who),
    body: { ops },
  });
  expect(res.status).toBe(200);
}

/** `who` is out for every dinner of the week: those cells are the other member's alone. */
async function outForDinner(who: Who) {
  const res = await api(hh.h.app, 'POST', '/api/household/context/ops', {
    cookie: cookie('a'),
    body: {
      ops: [
        {
          op: 'setAttendance',
          memberId: who === 'a' ? hh.ids.personA : hh.ids.personB,
          from: NEXT,
          to: '2026-03-15',
          meals: ['dinner'],
          value: 'out',
        },
      ],
    },
  });
  expect(res.status).toBe(200);
}
const aOutForDinner = () => outForDinner('a');

const generate = (who: Who, rev: number | null) =>
  api(hh.h.app, 'POST', `/api/weeks/${NEXT}/generate`, { cookie: cookie(who), body: { rev } });

async function storedDoc(): Promise<WeekDoc> {
  const [row] = await t.query<{ doc: unknown }>(
    `select doc from week_plan where start = '${NEXT}'`,
  );
  const loaded = loadWeekDoc(row?.doc, [hh.ids.personA, hh.ids.personB]);
  if (!loaded.ok) throw new Error('stored doc invalid');
  return loaded.value;
}
async function storedPerson(personId: string): Promise<PersonWeekDoc> {
  const [row] = await t.query<{ doc: unknown }>(
    `select p.doc from week_plan_person p join week_plan w on w.id = p.week_plan_id
     where p.person_id = '${personId}' and w.start = '${NEXT}'`,
  );
  const loaded = loadPersonWeekDoc(row?.doc, personId, NEXT);
  if (!loaded.ok) throw new Error('stored person doc invalid');
  return loaded.value;
}
/** The stored week passes `checkAll` against the generate's input, whose eaters are constraints()'s (leftovers off). */
async function expectStoredValid(doc: WeekDoc) {
  const input = planned.input;
  if (!input) throw new Error('no generate input');
  const sdb = scopedDb(t.db, await scopeForPerson(t.db, hh.ids.personA));
  // 032c: generation sets each eater's `acceptsLeftovers` from their own `eats_leftovers`.
  const c = await sdb.weekPlanning.constraints();
  expect(input.eaters).toEqual(
    c.eaters.map((e) => ({ ...e, acceptsLeftovers: c.leftovers[e.memberId] })),
  );
  const persons = {
    [hh.ids.personA]: await storedPerson(hh.ids.personA),
    [hh.ids.personB]: await storedPerson(hh.ids.personB),
  };
  expect(isWeekValid(checkAll(...forCheck(doc, persons), input))).toBe(true);
}
async function rows() {
  return {
    plans: await t.query(`select household_id, doc, rev from week_plan order by id`),
    persons: await t.query(`select person_id, doc, rev from week_plan_person order by person_id`),
  };
}

describe('AC7 planner wiring', () => {
  it.each<Who>(['a', 'b'])(
    "when %s generates, A's cells hold no peanut or excluded-food dish and at most one milk dish",
    async (who) => {
      const s = await seedRecipes();
      await aOutForDinner();
      await prefsOps('a', A_OPS);
      for (let round = 0; round < 2; round++) {
        const res = await generate(who, round === 0 ? null : round);
        expect(res.status).toBe(201);
        const doc = await storedDoc();
        await expectStoredValid(doc);
        const aCells = doc.meals.filter((m) => m.eaters.includes(hh.ids.personA));
        expect(aCells.length).toBeGreaterThan(0);
        const aDishes = [
          ...aCells.map((m) => m.recipeId),
          ...(await storedPerson(hh.ids.personA)).meals.map((m) => m.recipeId),
        ].filter((id): id is string => typeof id === 'string');
        expect(aDishes).not.toContain(s.peanut);
        expect(aDishes).not.toContain(s.tomato);
        expect(aDishes.filter((id) => s.milk.includes(id)).length).toBeLessThanOrEqual(1);
        // A's prefs never filter B's own cells: with this seed some B dinner holds a dish A avoids.
        const bOnly = doc.meals.filter(
          (m) => m.eaters.length === 1 && m.eaters[0] === hh.ids.personB,
        );
        expect(bOnly.length).toBe(7);
        const avoided = new Set([s.peanut, s.tomato, ...s.milk]);
        expect(bOnly.some((m) => typeof m.recipeId === 'string' && avoided.has(m.recipeId))).toBe(
          true,
        );
      }
    },
  );

  it.each<Who>(['a', 'b'])(
    "mirrored: when %s generates, B's (the partner's) prefs keep B's cells clear and never filter A's own",
    async (who) => {
      const s = await seedRecipes();
      await outForDinner('b');
      await prefsOps('b', A_OPS);
      const res = await generate(who, null);
      expect(res.status).toBe(201);
      const doc = await storedDoc();
      await expectStoredValid(doc);
      const bCells = doc.meals.filter((m) => m.eaters.includes(hh.ids.personB));
      expect(bCells.length).toBeGreaterThan(0);
      const bDishes = [
        ...bCells.map((m) => m.recipeId),
        ...(await storedPerson(hh.ids.personB)).meals.map((m) => m.recipeId),
      ].filter((id): id is string => typeof id === 'string');
      expect(bDishes).not.toContain(s.peanut);
      expect(bDishes).not.toContain(s.tomato);
      expect(bDishes.filter((id) => s.milk.includes(id)).length).toBeLessThanOrEqual(1);
      const aOnly = doc.meals.filter(
        (m) => m.eaters.length === 1 && m.eaters[0] === hh.ids.personA,
      );
      expect(aOnly.length).toBe(7);
      const avoided = new Set([s.peanut, s.tomato, ...s.milk]);
      expect(aOnly.some((m) => typeof m.recipeId === 'string' && avoided.has(m.recipeId))).toBe(
        true,
      );
    },
  );

  it("constraints() builds each member's Eater from their own row, with the bank alias of a pass", async () => {
    const [copy] = await t.query<{ id: string }>(
      `insert into recipe (household_id, content, name_key, origin, bank_id)
       values ('${hh.ids.h1}', '{"v":1,"name":"Ideia sintética"}', 'ideia sintetica', 'bank', 'ideia-x')
       returning id`,
    );
    await prefsOps('a', [...A_OPS, { op: 'rate', ref: bankRef('ideia-x'), rating: 'pass' }]);
    const sdb = scopedDb(t.db, await scopeForPerson(t.db, hh.ids.personB));
    const c = await sdb.weekPlanning.constraints();
    const [ea, eb] = c.eaters;
    expect(ea?.memberId).toBe(hh.ids.personA);
    expect(ea?.sensitivities).toEqual([
      { id: 'peanuts', level: 'allergy' },
      { id: 'lactose', level: 'smallOk' },
    ]);
    expect(ea?.excludedFoodIds).toEqual(['tomate']);
    expect(ea?.smallOkWeeklyCap).toBe(1);
    expect(ea?.blocked).toEqual([bankRef('ideia-x'), copy?.id].sort());
    expect(eb).toEqual(defaultEater(hh.ids.personB, null));
    expect(() => JSON.stringify(c)).toThrow();
  });
});

describe('AC12 (028e) affinity wiring', () => {
  it("constraints() carries the members' mean taste, with the bank alias, and generate uses it", async () => {
    const s = await seedRecipes();
    const [copy] = await t.query<{ id: string }>(
      `insert into recipe (household_id, content, name_key, origin, bank_id)
       values ('${hh.ids.h1}', '{"v":1,"name":"Ideia sintética"}', 'ideia sintetica', 'bank', 'ideia-x')
       returning id`,
    );
    const [one = '', two = ''] = s.milk;
    await prefsOps('a', [
      { op: 'rate', ref: one, rating: 'love' },
      { op: 'rate', ref: two, rating: 'like' },
      { op: 'rate', ref: bankRef('ideia-x'), rating: 'love' },
    ]);
    await prefsOps('b', [
      { op: 'rate', ref: one, rating: 'like' },
      { op: 'rate', ref: s.tomato, rating: 'pass' },
    ]);
    const sdb = scopedDb(t.db, await scopeForPerson(t.db, hh.ids.personB));
    const c = await sdb.weekPlanning.constraints();
    expect(c.affinity).toEqual({
      [one]: 0.75,
      [two]: 0.25,
      [bankRef('ideia-x')]: 0.5,
      [copy?.id ?? '']: 0.5,
    });
    expect(() => JSON.stringify(c)).toThrow();
    expect((await generate('a', null)).status).toBe(201);
    expect(planned.input?.affinity).toEqual(c.affinity);
  });

  it('no ratings anywhere: the affinity is empty, as before 028e', async () => {
    await seedRecipes();
    expect((await generate('b', null)).status).toBe(201);
    expect(planned.input?.affinity).toEqual({});
  });
});

describe("Privacy (028e): the other member's ratings and hard prefs never steer my single-eater cells (variety per eater-set)", () => {
  const idOf = (who: Who) => (who === 'a' ? hh.ids.personA : hh.ids.personB);
  const otherOf = (who: Who): Who => (who === 'a' ? 'b' : 'a');
  const attendance = (
    memberId: string,
    from: string,
    to: string,
    meals: string[],
    value: string,
  ) => ({
    op: 'setAttendance',
    memberId,
    from,
    to,
    meals,
    value,
  });
  async function contextOps(ops: unknown[]) {
    const res = await api(hh.h.app, 'POST', '/api/household/context/ops', {
      cookie: cookie('a'),
      body: { ops },
    });
    expect(res.status).toBe(200);
  }
  /** Everyone out for lunch and dinner: no shared cells, only each member's personal slots. */
  const nobodyHome = () =>
    contextOps(
      [hh.ids.personA, hh.ids.personB].map((id) =>
        attendance(id, NEXT, '2026-03-15', ['lunch', 'dinner'], 'out'),
      ),
    );
  /** `who` hides the dishes of their own single-eater cells from the other member. */
  async function mealNamesOff(who: Who) {
    const res = await api(hh.h.app, 'PATCH', '/api/me/sharing', {
      cookie: cookie(who),
      body: { personalMeals: false },
    });
    expect(res.status).toBe(200);
  }
  const norm = (text: string) => text.replace(/"rev":\d+/g, '"rev":0');

  /** `reader` generates and reads the week: their bodies, their person doc and their cells. */
  function reads(reader: Who) {
    let rev: number | null = null;
    return async () => {
      const gen = await generate(reader, rev);
      expect(gen.status).toBe(201);
      const text = await gen.text();
      rev = (JSON.parse(text) as { week: { rev: number } }).week.rev;
      const week = await (
        await api(hh.h.app, 'GET', `/api/weeks/${NEXT}`, { cookie: cookie(reader) })
      ).text();
      const doc = await storedDoc();
      return {
        bodies: [text, week].map(norm),
        mine: await storedPerson(idOf(reader)),
        cells: doc.meals.filter((m) => m.eaters.includes(idOf(reader))),
        all: doc.meals,
      };
    };
  }
  /** The dish `picked` holds least: any pull towards it would show in the picks. */
  const leastOf = (dishes: readonly string[], picked: readonly (string | null)[]) =>
    [...dishes].sort(
      (x, y) => picked.filter((id) => id === x).length - picked.filter((id) => id === y).length,
    )[0] ?? '';

  it.each<Who>(['a', 'b'])(
    "%s's like and love of a breakfast dish leave the other's personal week and reads byte-identical",
    async (rater) => {
      const reader = otherOf(rater);
      const dishes: string[] = [];
      for (const name of ['Papas um', 'Papas dois', 'Papas três', 'Papas quatro'])
        dishes.push(
          await addRecipe(recipe(name, { meals: ['lunch'], tags: ['breakfast', 'snack'] })),
        );
      await nobodyHome();
      await prefsOps(rater, [{ op: 'setPersonalSlots', slots: [] }]);
      const read = reads(reader);
      const before = await read();
      expect(before.all).toEqual([]);
      const target = leastOf(
        dishes,
        before.mine.meals.map((m) => m.recipeId),
      );
      for (const rating of ['like', 'love'] as const) {
        await prefsOps(rater, [{ op: 'rate', ref: target, rating }]);
        expect(await read()).toEqual(before);
      }
      // Not vacuous: the reader's own love of the same dish moves their picks, read as a favourite.
      await prefsOps(rater, [{ op: 'rate', ref: target, rating: null }]);
      await prefsOps(reader, [{ op: 'rate', ref: target, rating: 'love' }]);
      const own = await read();
      expect(own.mine).not.toEqual(before.mine);
      expect(own.mine.meals.some((m) => m.recipeId === target && m.why.includes('favourite'))).toBe(
        true,
      );
    },
  );

  it.each<Who>(['a', 'b'])(
    "%s's like and love leave the other's lone-diner and lunchbox cells, person doc and reads byte-identical",
    async (rater) => {
      const reader = otherOf(rater);
      const dishes: string[] = [];
      for (const name of ['Arroz um', 'Arroz dois', 'Arroz três', 'Arroz quatro', 'Arroz cinco'])
        dishes.push(await addRecipe(recipe(name)));
      // The rater is out all week; the reader eats alone and takes a lunchbox Mon-Tue.
      await contextOps([
        attendance(idOf(rater), NEXT, '2026-03-15', ['lunch', 'dinner'], 'out'),
        attendance(idOf(reader), NEXT, '2026-03-10', ['lunch'], 'lunchbox'),
      ]);
      await prefsOps(rater, [{ op: 'setPersonalSlots', slots: [] }]);
      const read = reads(reader);
      const before = await read();
      expect(new Set(before.all.map((m) => m.kind))).toEqual(new Set(['individual', 'lunchbox']));
      for (const m of before.all) expect(m.eaters).toEqual([idOf(reader)]);
      const target = leastOf(
        dishes,
        before.cells.map((m) => m.recipeId),
      );
      for (const rating of ['like', 'love'] as const) {
        await prefsOps(rater, [{ op: 'rate', ref: target, rating }]);
        expect(await read()).toEqual(before);
      }
      // Not vacuous: the reader's own love of the same dish moves their cells, read as a favourite.
      await prefsOps(rater, [{ op: 'rate', ref: target, rating: null }]);
      await prefsOps(reader, [{ op: 'rate', ref: target, rating: 'love' }]);
      const own = await read();
      expect(own.cells).not.toEqual(before.cells);
      expect(own.cells.some((m) => m.recipeId === target && m.why.includes('favourite'))).toBe(
        true,
      );
    },
  );

  /**
   * The rater eats every lunch and dinner alone; the reader takes a lunchbox Mon-Fri and is out
   * otherwise. No shared cell: before 028e's fix, variety (one protein a day, repeat gaps) carried
   * the rater's picks, and so their ratings and allergies, into the reader's lunchboxes. The rater
   * hides their own dishes (`personalMeals` off), so the reader's bodies show none of them.
   */
  async function soloWeek(rater: Who, likesFish = false) {
    const reader = otherOf(rater);
    const fish = {
      ...withIngredient({ key: 'peixe', name: 'Peixe', qty: 120, unit: 'g', contains: ['fish'] }),
    };
    const dishes = [
      await addRecipe(recipe('Peixe um', { protein: 'fish', ...fish })),
      await addRecipe(recipe('Peixe dois', { protein: 'fish', ...fish })),
      await addRecipe(recipe('Frango um', { protein: 'poultry' })),
      await addRecipe(recipe('Frango dois', { protein: 'poultry' })),
      await addRecipe(recipe('Ovos', { protein: 'eggs' })),
      await addRecipe(recipe('Porco', { protein: 'pork' })),
      await addRecipe(recipe('Vaca', { protein: 'redMeat' })),
      await addRecipe(recipe('Grão', { protein: 'legumes' })),
      // Enough dishes without fish that the rater's week needs no variety relax either way.
      await addRecipe(recipe('Lentilhas', { protein: 'legumes' })),
      await addRecipe(recipe('Feijão', { protein: 'legumes' })),
      await addRecipe(recipe('Ovos dois', { protein: 'eggs' })),
      await addRecipe(recipe('Porco dois', { protein: 'pork' })),
      await addRecipe(recipe('Vaca dois', { protein: 'redMeat' })),
    ];
    await contextOps([
      attendance(idOf(reader), NEXT, '2026-03-15', ['dinner'], 'out'),
      attendance(idOf(reader), NEXT, '2026-03-13', ['lunch'], 'lunchbox'),
      attendance(idOf(reader), '2026-03-14', '2026-03-15', ['lunch'], 'out'),
    ]);
    await prefsOps(rater, [{ op: 'setPersonalSlots', slots: [] }]);
    await prefsOps(reader, [{ op: 'setPersonalSlots', slots: [] }]);
    await mealNamesOff(rater);
    // The rater's own like of both fish dishes puts fish on their week whatever the recipe ids.
    if (likesFish)
      await prefsOps(
        rater,
        dishes.slice(0, 2).map((ref) => ({ op: 'rate', ref, rating: 'like' }) as const),
      );
    const read = reads(reader);
    const before = await read();
    expect(before.all.some((m) => m.kind === 'shared')).toBe(false);
    expect(before.cells.map((m) => m.kind)).toEqual(Array(5).fill('lunchbox'));
    expect(before.all.filter((m) => m.eaters.join() === idOf(rater))).toHaveLength(14);
    const raterCells = (r: typeof before) =>
      r.all.filter((m) => m.eaters.includes(idOf(rater))).map((m) => m.recipeId);
    /** What the reader sees and holds: their bodies, their person doc and their own cells. */
    const readerOf = (r: typeof before) => ({ bodies: r.bodies, mine: r.mine, cells: r.cells });
    return { dishes, fishIds: dishes.slice(0, 2), read, before, raterCells, readerOf };
  }

  it.each<Who>(['a', 'b'])(
    "%s's like and love on their own lone-diner week leave the other's lunchboxes and reads byte-identical",
    async (rater) => {
      const { dishes, read, before, raterCells, readerOf } = await soloWeek(rater);
      let moved = 0;
      for (const target of dishes)
        for (const rating of ['like', 'love', null] as const) {
          await prefsOps(rater, [{ op: 'rate', ref: target, rating }]);
          const after = await read();
          expect(readerOf(after)).toEqual(readerOf(before));
          if (JSON.stringify(raterCells(after)) !== JSON.stringify(raterCells(before))) moved += 1;
        }
      // Not vacuous: the ratings do move the rater's own cells.
      expect(moved).toBeGreaterThan(0);
    },
  );

  it.each<Who>(['a', 'b'])(
    "%s's fish allergy on their own lone-diner week leaves the other's lunchboxes and reads byte-identical",
    async (rater) => {
      const { fishIds, read, before, raterCells, readerOf } = await soloWeek(rater, true);
      expect(raterCells(before).some((id) => fishIds.includes(id ?? ''))).toBe(true);
      await prefsOps(rater, [{ op: 'setSensitivity', id: 'fish', level: 'allergy' }]);
      const after = await read();
      // Not vacuous: the allergy moves the rater's own cells off every fish dish.
      expect(raterCells(after).some((id) => fishIds.includes(id ?? ''))).toBe(false);
      expect(readerOf(after)).toEqual(readerOf(before));
    },
  );

  /**
   * 028e2: the week's `relaxed` notice is the reader's own (shared and own cells). The rater's milk
   * allergy leaves two dishes for the 14 meals they eat alone, so their own week relaxes; the
   * reader's lunchboxes do not, and before 028e2 the reader's body carried the rater's bit.
   */
  it.each<Who>(['a', 'b'])(
    "%s's allergy relaxes only their own week: the other's relaxed bit and reads stay byte-identical",
    async (rater) => {
      const reader = otherOf(rater);
      const milk = withIngredient({
        key: 'leite',
        name: 'Leite',
        qty: 100,
        unit: 'ml',
        contains: ['milk'],
      });
      await addRecipe(recipe('Arroz um'));
      await addRecipe(recipe('Arroz dois'));
      for (const [name, protein] of [
        ['Peixe com natas', 'fish'],
        ['Frango com natas', 'poultry'],
        ['Ovos com queijo', 'eggs'],
        ['Porco com natas', 'pork'],
        ['Vaca com queijo', 'redMeat'],
        ['Grão com queijo', 'legumes'],
      ] as const)
        await addRecipe(recipe(name, { protein, ...milk }));
      await contextOps([
        attendance(idOf(reader), NEXT, '2026-03-15', ['dinner'], 'out'),
        attendance(idOf(reader), NEXT, '2026-03-13', ['lunch'], 'lunchbox'),
        attendance(idOf(reader), '2026-03-14', '2026-03-15', ['lunch'], 'out'),
      ]);
      await prefsOps(rater, [{ op: 'setPersonalSlots', slots: [] }]);
      await prefsOps(reader, [{ op: 'setPersonalSlots', slots: [] }]);
      await mealNamesOff(rater);
      const read = reads(reader);
      const relaxedOf = (bodies: readonly string[]) =>
        bodies.map((b) => {
          const o = JSON.parse(b) as { relaxed?: boolean; week?: { relaxed: boolean } };
          return o.week?.relaxed ?? o.relaxed;
        });
      const before = await read();
      expect(before.all.some((m) => m.kind === 'shared')).toBe(false);
      expect(relaxedOf(before.bodies)).toEqual([false, false]);
      await prefsOps(rater, [{ op: 'setSensitivity', id: 'milk', level: 'allergy' }]);
      const after = await read();
      expect(after.bodies).toEqual(before.bodies);
      expect(after.mine).toEqual(before.mine);
      expect(after.cells).toEqual(before.cells);
      // Not vacuous: the rater's own week relaxed, stored in their own person doc and read by them.
      expect((await storedPerson(idOf(rater))).relaxed).toContain('variety');
      // 028e2 (N2): the household row keeps no week-wide codes or counts.
      expect((await storedDoc()).relaxed).toEqual([]);
      expect((await storedDoc()).stats).toEqual({ cells: 0, filled: 0, known: 0, newDistinct: 0 });
      const own = await (
        await api(hh.h.app, 'GET', `/api/weeks/${NEXT}`, { cookie: cookie(rater) })
      ).text();
      expect(relaxedOf([own])).toEqual([true]);
    },
  );

  /**
   * 028e2 review: a shared cell's `why` is judged only on cells all its eaters eat. The rater
   * lunches alone (dishes hidden) and dinners are shared fish. The rater's milk allergy leaves fish
   * lunches only, the same protein as that day's shared dinner; before the fix the shared dinner's
   * `why` turned `relaxedVariety` and so told the reader what the rater's hidden lunch held.
   */
  it.each<Who>(['a', 'b'])(
    "%s's allergy on their own lunches leaves the shared dinners' why and the other's reads byte-identical",
    async (rater) => {
      const reader = otherOf(rater);
      const milk = withIngredient({
        key: 'leite',
        name: 'Leite',
        qty: 100,
        unit: 'ml',
        contains: ['milk'],
      });
      const fishLunches: string[] = [];
      for (const n of ['um', 'dois', 'três', 'quatro', 'cinco', 'seis', 'sete']) {
        await addRecipe(
          recipe(`Frango com natas ${n}`, { meals: ['lunch'], protein: 'poultry', ...milk }),
        );
        fishLunches.push(
          await addRecipe(recipe(`Peixe almoço ${n}`, { meals: ['lunch'], protein: 'fish' })),
        );
        await addRecipe(recipe(`Peixe jantar ${n}`, { meals: ['dinner'], protein: 'fish' }));
      }
      // No bank ideas: every shared dinner is fish whatever the rater's lunches hold.
      await contextOps([
        attendance(idOf(reader), NEXT, '2026-03-15', ['lunch'], 'out'),
        { op: 'setNovelty', level: 'none' },
      ]);
      await prefsOps(rater, [{ op: 'setPersonalSlots', slots: [] }]);
      await prefsOps(reader, [{ op: 'setPersonalSlots', slots: [] }]);
      await mealNamesOff(rater);
      const read = reads(reader);
      const before = await read();
      expect(before.cells.filter((m) => m.kind === 'shared' && m.recipeId !== null)).toHaveLength(
        7,
      );
      await prefsOps(rater, [{ op: 'setSensitivity', id: 'milk', level: 'allergy' }]);
      const after = await read();
      // Not vacuous: every rater lunch is now fish, the protein of that day's shared dinner.
      const lunches = after.all.filter((m) => m.meal === 'lunch');
      expect(lunches).toHaveLength(7);
      expect(lunches.every((m) => fishLunches.includes(m.recipeId ?? ''))).toBe(true);
      expect(after.bodies).toEqual(before.bodies);
      expect(after.mine).toEqual(before.mine);
      expect(after.cells).toEqual(before.cells);
    },
  );

  /**
   * 028e2 safety review (N1): the known share and `maxNew` are counted per eater-set, and shared
   * units are placed first. The rater dines alone (dishes hidden) on dinner-only milk dishes; the
   * shared lunches mix own dishes with bank ideas. The rater's milk allergy empties every lone
   * dinner, which a household-wide known share would count against the shared lunches.
   */
  describe('with a synthetic bank', () => {
    const idea = (name: string) => {
      const p = prepareRecipe(recipe(name, { meals: ['lunch'] }), foodReference());
      if (!p.ok) throw new Error('prepare failed');
      return p;
    };
    const BANK: ReadonlyMap<string, PreparedRecipe> = new Map([
      ['ideia-um', idea('Ideia um')],
      ['ideia-dois', idea('Ideia dois')],
      ['ideia-tres', idea('Ideia três')],
    ]);
    beforeEach(async () => {
      await t.close();
      t = await createTestDb();
      hh = await seedLinkedHouseholds(t.db, {
        app: { clock: () => NOW, newSeed: () => 4242, weekBank: () => BANK },
      });
    });

    it.each<Who>(['a', 'b'])(
      "%s's allergy empties their lone dinners: the shared lunches with bank ideas and the other's reads stay byte-identical",
      async (rater) => {
        const reader = otherOf(rater);
        const milk = withIngredient({
          key: 'leite',
          name: 'Leite',
          qty: 100,
          unit: 'ml',
          contains: ['milk'],
        });
        // Three own lunch dishes cover six of the seven shared lunches (repeat gap, two cooks
        // each): the rest go to bank ideas.
        for (const n of ['um', 'dois', 'três'])
          await addRecipe(recipe(`Arroz almoço ${n}`, { meals: ['lunch'] }));
        for (const n of ['um', 'dois', 'três', 'quatro', 'cinco'])
          await addRecipe(recipe(`Arroz doce jantar ${n}`, { meals: ['dinner'], ...milk }));
        await contextOps([
          attendance(idOf(reader), NEXT, '2026-03-15', ['dinner'], 'out'),
          { op: 'setNovelty', level: 'adventurous' },
        ]);
        await prefsOps(rater, [{ op: 'setPersonalSlots', slots: [] }]);
        await prefsOps(reader, [{ op: 'setPersonalSlots', slots: [] }]);
        await mealNamesOff(rater);
        const read = reads(reader);
        const before = await read();
        const dinners = (r: typeof before) =>
          r.all.filter((m) => m.meal === 'dinner').map((m) => m.recipeId);
        // Not vacuous: the shared lunches take bank ideas, and the rater's dinners are all filled.
        const lunches = before.cells.filter((m) => m.kind === 'shared');
        expect(lunches).toHaveLength(7);
        expect(lunches.some((m) => m.recipeId?.startsWith('bank:') === true)).toBe(true);
        expect(dinners(before)).toHaveLength(7);
        expect(dinners(before).every((id) => id !== null)).toBe(true);
        await prefsOps(rater, [{ op: 'setSensitivity', id: 'milk', level: 'allergy' }]);
        const after = await read();
        expect(dinners(after).every((id) => id === null)).toBe(true);
        expect(after.bodies).toEqual(before.bodies);
        expect(after.mine).toEqual(before.mine);
        expect(after.cells).toEqual(before.cells);
      },
    );
  });
});

describe('A new allergy on a stored week', () => {
  it('A can list options for and swap out each shared cell holding a dish A became allergic to', async () => {
    const s = await seedRecipes();
    const milk = new Set(s.milk);
    const hasMilk = (id: string | null | undefined) => typeof id === 'string' && milk.has(id);
    expect((await generate('a', null)).status).toBe(201);
    const offending = (await storedDoc()).meals.filter(
      (m) => m.kind === 'shared' && m.eaters.includes(hh.ids.personA) && hasMilk(m.recipeId),
    );
    expect(offending.length).toBeGreaterThanOrEqual(2);
    await prefsOps('a', [{ op: 'setSensitivity', id: 'milk', level: 'allergy' }]);
    let rev = 1;
    for (const cell of offending) {
      const path = `/api/weeks/${NEXT}/meals/${encodeURIComponent(cell.key)}`;
      const res = await api(hh.h.app, 'GET', `${path}/options`, { cookie: cookie('a') });
      expect(res.status).toBe(200);
      const ids = ((await res.json()) as { options: { id: string }[] }).options.map((o) => o.id);
      expect(ids.length).toBeGreaterThan(0);
      expect(ids.filter(hasMilk)).toEqual([]);
      const swap = await api(hh.h.app, 'PATCH', path, {
        cookie: cookie('a'),
        body: { recipeId: ids[0], rev },
      });
      expect(swap.status).toBe(200);
      rev = ((await swap.json()) as { week: { rev: number } }).week.rev;
    }
    const left = (await storedDoc()).meals.filter(
      (m) => m.eaters.includes(hh.ids.personA) && hasMilk(m.recipeId),
    );
    expect(left).toEqual([]);
  });
});

describe("AC7 swaps respect A's cap and excluded food", () => {
  const patch = (key: string, recipeId: string, rev: number) =>
    api(hh.h.app, 'PATCH', `/api/weeks/${NEXT}/meals/${encodeURIComponent(key)}`, {
      cookie: cookie('a'),
      body: { recipeId, rev },
    });
  const optionsOf = async (key: string) => {
    const res = await api(
      hh.h.app,
      'GET',
      `/api/weeks/${NEXT}/meals/${encodeURIComponent(key)}/options`,
      { cookie: cookie('a') },
    );
    expect(res.status).toBe(200);
    return ((await res.json()) as { options: { id: string }[] }).options.map((o) => o.id);
  };

  it("a swap into a second lactose dish over A's cap of 1, or into the excluded food, is refused", async () => {
    const s = await seedRecipes();
    await prefsOps('a', A_OPS);
    expect((await generate('a', null)).status).toBe(201);
    const hasMilk = (id: string | null | undefined) =>
      typeof id === 'string' && s.milk.includes(id);
    const aShared = () =>
      storedDoc().then((d) =>
        d.meals.filter(
          (m) =>
            m.kind === 'shared' &&
            m.eaters.includes(hh.ids.personA) &&
            typeof m.recipeId === 'string',
        ),
      );
    let rev = 1;
    // A eats exactly one lactose dish: the cap of 1 is reached.
    if (!(await aShared()).some((m) => hasMilk(m.recipeId))) {
      let swapped = false;
      for (const cell of await aShared()) {
        const pick = (await optionsOf(cell.key)).find(hasMilk);
        if (!pick) continue;
        const res = await patch(cell.key, pick, rev);
        expect(res.status).toBe(200);
        rev = ((await res.json()) as { week: { rev: number } }).week.rev;
        swapped = true;
        break;
      }
      expect(swapped).toBe(true);
    }
    const cells = await aShared();
    expect(cells.filter((m) => hasMilk(m.recipeId))).toHaveLength(1);
    const target = cells.find((m) => !hasMilk(m.recipeId));
    if (!target) throw new Error('no plain shared cell of A');
    const before = await rows();
    const listed = await optionsOf(target.key);
    expect(listed.length).toBeGreaterThan(0);
    for (const id of [...s.milk, s.tomato]) {
      expect(listed).not.toContain(id);
      const res = await patch(target.key, id, rev);
      expect(res.status).toBe(409);
      expect(await rows()).toEqual(before);
    }
  });
});

describe('AC7 fail closed', () => {
  async function corruptA() {
    await t.query(
      `insert into food_prefs (person_id, doc, rev) values ('${hh.ids.personA}', '{"v":1,"sensitivities":"§"}', 3)
       on conflict (person_id) do update set doc = excluded.doc`,
    );
  }

  it("an invalid stored doc of A makes B's generate a 500 (codes only) and writes nothing", async () => {
    await seedRecipes();
    await corruptA();
    const before = await rows();
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const res = await generate('b', null);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'internal' });
    expect(await rows()).toEqual(before);
    const lines = log.mock.calls.map((c) => c.map(String).join(' '));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^week_doc_invalid(:prefs:[a-zA-Z]+)+$/);
  });

  it('a present row of A whose doc is a jsonb null fails closed in constraints(), never as no prefs', async () => {
    // Test seam: the table's check forbids a non-object doc; drop it to reach the defensive path.
    await t.query('alter table food_prefs drop constraint food_prefs_doc_check');
    await t.query(
      `insert into food_prefs (person_id, doc) values ('${hh.ids.personA}', 'null'::jsonb)`,
    );
    const sdb = scopedDb(t.db, await scopeForPerson(t.db, hh.ids.personB));
    const err = await sdb.weekPlanning.constraints().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StoredWeekInvalid);
    expect((err as StoredWeekInvalid).codes).toEqual(['prefs:nullDoc']);
  });

  it('an invalid stored doc of A makes a swap a 500 and leaves the stored week as it is', async () => {
    await seedRecipes();
    expect((await generate('a', null)).status).toBe(201);
    const doc = await storedDoc();
    const cell = doc.meals.find((m) => typeof m.recipeId === 'string');
    if (!cell) throw new Error('no filled cell');
    const other = (
      await t.query<{ id: string }>(`select id from recipe where name_key = 'arroz um'`)
    )[0]?.id;
    const target =
      other === cell.recipeId
        ? (await t.query<{ id: string }>(`select id from recipe where name_key = 'arroz dois'`))[0]
            ?.id
        : other;
    await corruptA();
    const before = await rows();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const res = await api(
      hh.h.app,
      'PATCH',
      `/api/weeks/${NEXT}/meals/${encodeURIComponent(cell.key)}`,
      {
        cookie: cookie('b'),
        body: { recipeId: target, rev: 1 },
      },
    );
    expect(res.status).toBe(500);
    expect(await rows()).toEqual(before);
  });
});

describe('Privacy: twin runs', () => {
  it("A's prefs without effect on picks give B a byte-identical generated week", async () => {
    await seedRecipes();
    await aOutForDinner();
    const first = await generate('b', null);
    expect(first.status).toBe(201);
    const one = (await first.text()).replace(/"rev":\d+/g, '"rev":0');
    await prefsOps('a', [
      { op: 'setSensitivity', id: 'lupin', level: 'allergy' },
      // A food no committed bank recipe uses: excluding one that a bank idea uses would shrink the
      // shared candidate pool and change the shared picks (the accepted ADR-042 residual).
      { op: 'setExcludedFood', foodId: 'alperce', excluded: true },
      { op: 'setOnboarding', status: 'skipped' },
      { op: 'rate', ref: '00000000-0000-4000-8000-0000000000ff', rating: 'pass' },
      { op: 'rate', ref: bankRef('ideia-desconhecida'), rating: 'love' },
    ]);
    const second = await generate('b', 1);
    expect(second.status).toBe(201);
    const two = (await second.text()).replace(/"rev":\d+/g, '"rev":0');
    expect(two).toBe(one);
    expect(two).not.toMatch(/lupin|alperce|skipped|ideia-desconhecida/);
  });
});

describe("Privacy (028d): a member's avoid tags and personal slots never reach the other", () => {
  const READS = [
    `/api/weeks/${NEXT}`,
    '/api/me',
    '/api/household',
    '/api/household/context',
    '/api/me/food-prefs',
    '/api/me/context',
  ];
  const norm = (text: string) => text.replace(/"rev":\d+/g, '"rev":0');

  it.each<[Who, Who]>([
    ['a', 'b'],
    ['b', 'a'],
  ])('%s writes, %s reads byte-identical answers', async (writer, reader) => {
    await seedRecipes();
    await aOutForDinner();
    let rev: number | null = null;
    const read = async () => {
      const gen = await generate(reader, rev);
      expect(gen.status).toBe(201);
      const text = await gen.text();
      rev = (JSON.parse(text) as { week: { rev: number } }).week.rev;
      const rest = await Promise.all(
        READS.map(async (p) => (await api(hh.h.app, 'GET', p, { cookie: cookie(reader) })).text()),
      );
      return [text, ...rest].map(norm);
    };
    const before = await read();
    // Tags no synthetic recipe carries, so the writer's own picks do not move either.
    await prefsOps(writer, [
      { op: 'setAvoidTag', tag: 'spicy', avoid: true },
      { op: 'setAvoidTag', tag: 'raw', avoid: true },
      { op: 'setAvoidTag', tag: 'soup', avoid: true },
    ]);
    expect(await read()).toEqual(before);
    await prefsOps(writer, [
      { op: 'setPersonalSlots', slots: ['breakfast', 'midMorning', 'afternoonSnack', 'supper'] },
    ]);
    expect(await read()).toEqual(before);
    await prefsOps(writer, [{ op: 'setPersonalSlots', slots: [] }]);
    const after = await read();
    expect(after).toEqual(before);
    for (const text of after) expect(text).not.toMatch(/spicy|"raw"|"soup"/);
  });
});

describe("Privacy: B's answers on a stored week ignore A's prefs (S2)", () => {
  const UNKNOWN = '00000000-0000-4000-8000-000000000999';
  const path = (key: string) => `/api/weeks/${NEXT}/meals/${encodeURIComponent(key)}`;
  const bGet = (p: string) => api(hh.h.app, 'GET', p, { cookie: cookie('b') });
  const bPatch = (key: string, recipeId: string) =>
    api(hh.h.app, 'PATCH', path(key), { cookie: cookie('b'), body: { recipeId, rev: 1 } });
  const optionIds = async (key: string) => {
    const res = await bGet(`${path(key)}/options`);
    expect(res.status).toBe(200);
    return ((await res.json()) as { options: { id: string }[] }).options.map((o) => o.id);
  };

  it("B's week, B's own-cell options and B's shared-cell refusal are byte-identical with and without A's prefs", async () => {
    const s = await seedRecipes();
    await aOutForDinner();
    expect((await generate('a', null)).status).toBe(201);
    const doc = await storedDoc();
    const bOnly = doc.meals.filter((m) => m.eaters.length === 1 && m.eaters[0] === hh.ids.personB);
    expect(bOnly.length).toBe(7);
    // Options list at most SWAP_LIMITS.options (8) dishes, ranked partly by random recipe ids: with
    // 11 lunch dishes the peanut one could rank out of every list. Archiving three plain dishes
    // leaves at most 8 candidates per cell, so the peanut dish is listed whenever its gate passes.
    const plain = await t.query<{ id: string }>(
      `select id from recipe where name_key in ('arroz quatro', 'arroz cinco', 'torrada')`,
    );
    expect(plain).toHaveLength(3);
    for (const { id } of plain)
      expect(
        (await api(hh.h.app, 'DELETE', `/api/recipes/${id}`, { cookie: cookie('a') })).status,
      ).toBe(204);
    // A shared cell where, without A's prefs, B may swap in the peanut dish.
    const shared = doc.meals.filter((m) => m.kind === 'shared' && m.eaters.length === 2);
    let target: string | undefined;
    for (const m of shared)
      if ((await optionIds(m.key)).includes(s.peanut)) {
        target = m.key;
        break;
      }
    if (!target) throw new Error('no shared cell offering the peanut dish');
    const read = async () => ({
      week: await (await bGet(`/api/weeks/${NEXT}`)).text(),
      options: await Promise.all(
        bOnly.map(async (m) => (await bGet(`${path(m.key)}/options`)).text()),
      ),
    });
    const refusal = async (key: string, id: string) => {
      const res = await bPatch(key, id);
      return { status: res.status, body: await res.text() };
    };
    const before = await read();
    const unknownBefore = await refusal(target, UNKNOWN);
    expect(unknownBefore.status).toBe(409);

    await prefsOps('a', A_OPS);
    const stored = await rows();
    const after = await read();
    expect(after).toEqual(before);
    // ("tomate" is also a synthetic recipe name, so only the prefs vocabulary is checked.)
    for (const text of [after.week, ...after.options])
      expect(text).not.toMatch(/peanuts|lactose|"allergy"|"smallOk"|smallOkWeeklyCap/);
    // A's allergy now refuses the peanut dish on the shared cell: the same answer as an unknown id.
    const refused = await refusal(target, s.peanut);
    expect(refused).toEqual(unknownBefore);
    expect(await refusal(target, UNKNOWN)).toEqual(unknownBefore);
    expect(await rows()).toEqual(stored);

    // Without A's peanut allergy the same swap goes through: the refusal above was A's prefs.
    await prefsOps('a', [{ op: 'setSensitivity', id: 'peanuts', level: null }]);
    expect((await bPatch(target, s.peanut)).status).toBe(200);
  });
});

describe("Own plan-fit badges read only the viewer's own prefs (S1)", () => {
  async function plansForBoth() {
    for (const id of [hh.ids.personA, hh.ids.personB])
      await seedActivePlan(
        scopedDb(t.db, await scopeForPerson(t.db, id)),
        SYNTHETIC_PLAN,
        '2026-02-01',
      );
  }
  const fitsOf = async (who: Who) => {
    const res = await api(hh.h.app, 'GET', `/api/weeks/${NEXT}`, { cookie: cookie(who) });
    expect(res.status).toBe(200);
    return ((await res.json()) as { week: { mine: { fits: Record<string, string> } } }).week.mine
      .fits;
  };

  it("each viewer's badge gets their own sensitivities and excluded foods, never the other's", async () => {
    await seedRecipes();
    await plansForBoth();
    await prefsOps('a', A_OPS);
    await prefsOps('b', [{ op: 'setSensitivity', id: 'fish', level: 'strict' }]);
    expect((await generate('a', null)).status).toBe(201);
    planned.fitsPrefs = [];
    expect(Object.keys(await fitsOf('a')).length).toBeGreaterThan(0);
    expect(Object.keys(await fitsOf('b')).length).toBeGreaterThan(0);
    expect(planned.fitsPrefs).toEqual([
      {
        viewer: hh.ids.personA,
        person: {
          sensitivities: [
            { id: 'peanuts', level: 'allergy' },
            { id: 'lactose', level: 'smallOk' },
          ],
          excludedFoodIds: ['tomate'],
        },
      },
      {
        viewer: hh.ids.personB,
        person: { sensitivities: [{ id: 'fish', level: 'strict' }], excludedFoodIds: [] },
      },
    ]);
  });

  it("B's badges are byte-identical when A's prefs change", async () => {
    await seedRecipes();
    await plansForBoth();
    expect((await generate('a', null)).status).toBe(201);
    const read = async () =>
      (await api(hh.h.app, 'GET', `/api/weeks/${NEXT}`, { cookie: cookie('b') })).text();
    const before = await read();
    expect(Object.keys(await fitsOf('b')).length).toBeGreaterThan(0);
    await prefsOps('a', [
      ...A_OPS,
      { op: 'setSensitivity', id: 'fish', level: 'allergy' },
      { op: 'setExcludedFood', foodId: 'leite-meio-gordo', excluded: true },
    ]);
    expect(await read()).toBe(before);
  });

  it('an invalid stored prefs doc of the viewer makes their week read a 500 (codes only)', async () => {
    await seedRecipes();
    await plansForBoth();
    expect((await generate('a', null)).status).toBe(201);
    await t.query(
      `insert into food_prefs (person_id, doc) values ('${hh.ids.personB}', '{"v":2}')`,
    );
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const res = await api(hh.h.app, 'GET', `/api/weeks/${NEXT}`, { cookie: cookie('b') });
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'internal' });
    const lines = log.mock.calls.map((c) => c.map(String).join(' '));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^prefs_doc_invalid(:[a-zA-Z]+)+$/);
  });
});
