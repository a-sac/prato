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
import { scopedDb } from '../db/scoped.ts';
import { createTestDb, type TestDb } from '../db/test/pglite.ts';
import { scopeForPerson } from '../db/test/scope.ts';
import { api, type Household, seedLinkedHouseholds } from '../http/test/api.ts';

/** The `PlannerInput` of the last generate, so the stored week can be re-judged with `checkAll`. */
const planned = vi.hoisted(() => ({ input: null as PlannerInput | null }));
vi.mock('@prato/domain', async (importOriginal) => {
  const d = await importOriginal<typeof import('@prato/domain')>();
  return {
    ...d,
    generateWeek: (input: PlannerInput): ReturnType<typeof generateWeek> => {
      planned.input = input;
      return d.generateWeek(input);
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
  const peanut = await addRecipe(
    recipe(
      'Caril de amendoim',
      withIngredient({
        key: 'amendoim',
        name: 'Amendoim',
        qty: 30,
        unit: 'g',
        contains: ['peanuts'],
      }),
    ),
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

/** A is out for every dinner of the week: those cells are B's alone. */
async function aOutForDinner() {
  const res = await api(hh.h.app, 'POST', '/api/household/context/ops', {
    cookie: cookie('a'),
    body: {
      ops: [
        {
          op: 'setAttendance',
          memberId: hh.ids.personA,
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
/** The stored week passes `checkAll` against the generate's input, whose eaters are constraints()'s. */
async function expectStoredValid(doc: WeekDoc) {
  const input = planned.input;
  if (!input) throw new Error('no generate input');
  const sdb = scopedDb(t.db, await scopeForPerson(t.db, hh.ids.personA));
  expect(input.eaters).toEqual((await sdb.weekPlanning.constraints()).eaters);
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
      { op: 'setExcludedFood', foodId: 'pepino', excluded: true },
      { op: 'setOnboarding', status: 'skipped' },
      { op: 'rate', ref: '00000000-0000-4000-8000-0000000000ff', rating: 'pass' },
      { op: 'rate', ref: bankRef('ideia-desconhecida'), rating: 'love' },
    ]);
    const second = await generate('b', 1);
    expect(second.status).toBe(201);
    const two = (await second.text()).replace(/"rev":\d+/g, '"rev":0');
    expect(two).toBe(one);
    expect(two).not.toMatch(/lupin|pepino|skipped|ideia-desconhecida/);
  });
});
