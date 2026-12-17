/**
 * Spec 028g AC15 contract: `GET /api/weeks/sample` is a dry run of generate for next Monday. PGlite
 * with synthetic H1 (A owner, B partner) and H2 (C); synthetic recipes only. Covers the shape and
 * the shared-cells-only projection, `empty`, the seed from `start` only, the snapshot equality
 * (nothing stored), the per-person rate limit, A's hard exclusions, the fail-closed path and twin
 * runs that give B byte-identical bodies.
 */
import { type FoodPrefsOp } from '@prato/domain';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SAMPLE_RATE_LIMIT } from '../db/mcp-principal.ts';
import { createTestDb, type TestDb } from '../db/test/pglite.ts';
import { api, type Household, seedLinkedHouseholds } from '../http/test/api.ts';

// Wednesday 2026-03-04 in Lisbon: next week starts Monday 03-09.
const NOW = new Date('2026-03-04T10:00:00Z');
const NEXT = '2026-03-09';

let t: TestDb;
let hh: Household;
let seeds = 0;

beforeEach(async () => {
  seeds = 0;
  t = await createTestDb();
  // A different generate seed on every call: the sample must never depend on it.
  hh = await seedLinkedHouseholds(t.db, { app: { clock: () => NOW, newSeed: () => ++seeds } });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await t.close();
});

type Who = 'a' | 'b' | 'c';
const appOf = (who: Who) => (who === 'c' ? hh.hc.app : hh.h.app);
const sample = (who: Who) =>
  api(appOf(who), 'GET', '/api/weeks/sample', { cookie: hh.cookies[who] });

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
    tags: ['rice'],
    ingredients: [{ key: 'arroz', name: 'Arroz cozido', qty: 200, unit: 'g' }],
    steps: ['Aquecer o arroz.'],
    ...over,
  };
}

async function addRecipe(content: unknown, who: Who = 'a'): Promise<string> {
  const res = await api(appOf(who), 'POST', '/api/recipes', {
    cookie: hh.cookies[who],
    body: { content },
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

const PEANUT = 'Caril de amendoim';
async function seedRecipes() {
  for (const name of ['Arroz um', 'Arroz dois', 'Arroz três', 'Arroz quatro', 'Arroz cinco'])
    await addRecipe(recipe(name));
  for (const name of [PEANUT, 'Salada de amendoim'])
    await addRecipe(
      recipe(name, {
        totalMinutes: 10,
        activeMinutes: 5,
        ingredients: [
          { key: 'arroz', name: 'Arroz cozido', qty: 200, unit: 'g' },
          { key: 'amendoim', name: 'Amendoim', qty: 30, unit: 'g', contains: ['peanuts'] },
        ],
      }),
    );
}

async function prefsOps(who: Who, ops: readonly FoodPrefsOp[]) {
  const res = await api(appOf(who), 'POST', '/api/me/food-prefs/ops', {
    cookie: hh.cookies[who],
    body: { ops },
  });
  expect(res.status).toBe(200);
}

async function outForDinner(who: 'a' | 'b') {
  const res = await api(hh.h.app, 'POST', '/api/household/context/ops', {
    cookie: hh.cookies.a,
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

interface Sample {
  start: string;
  people: number;
  days: { date: string; meals: { meal: string; name: string | null }[] }[];
  known: number;
  new: number;
}

/** Every table the sample could touch except the rate-limit counter. */
async function snapshot() {
  return {
    plans: await t.query('select * from week_plan order by id'),
    persons: await t.query('select * from week_plan_person order by week_plan_id, person_id'),
    recipes: await t.query('select * from recipe order by id'),
    prefs: await t.query('select * from food_prefs order by person_id'),
    context: await t.query('select * from household_context order by household_id'),
  };
}

describe('GET /api/weeks/sample (028g AC15)', () => {
  it('needs a session', async () => {
    const res = await api(hh.h.app, 'GET', '/api/weeks/sample');
    expect(res.status).toBe(401);
  });

  it('answers { empty: true } without household recipes (NO_RECIPES)', async () => {
    const res = await sample('a');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ empty: true });
  });

  it('projects next Monday: 7 days, shared cells only, names only', async () => {
    await seedRecipes();
    await outForDinner('a');
    const res = await sample('a');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = (await res.json()) as Sample;
    expect(body.start).toBe(NEXT);
    expect(body.people).toBe(2);
    expect(body.days).toHaveLength(7);
    // A is out for every dinner: those cells are B's alone and never shown.
    for (const d of body.days) expect(d.meals.map((m) => m.meal)).toEqual(['lunch']);
    expect(body.days.every((d) => d.meals.every((m) => typeof m.name === 'string'))).toBe(true);
    expect(body.known).toBeGreaterThan(0);
    // Bank ideas may join shared cells, never past the default novelty cap of 2.
    expect(body.new).toBeLessThanOrEqual(2);
    expect(Object.keys(body).sort()).toEqual(['days', 'known', 'new', 'people', 'start']);
    const text = JSON.stringify(body);
    for (const leak of ['why', 'key', 'relaxed', 'servings', 'recipeId', 'eaters', hh.ids.personA])
      expect(text).not.toContain(leak);
  });

  it('is the same on every call and for both members: the seed comes from start only', async () => {
    await seedRecipes();
    const first = await (await sample('a')).text();
    expect(await (await sample('a')).text()).toBe(first);
    expect(await (await sample('b')).text()).toBe(first);
  });

  it('stores nothing (table snapshot equal), also next to a stored week', async () => {
    await seedRecipes();
    const before = await snapshot();
    expect((await sample('a')).status).toBe(200);
    expect(await snapshot()).toEqual(before);
    const gen = await api(hh.h.app, 'POST', `/api/weeks/${NEXT}/generate`, {
      cookie: hh.cookies.a,
      body: { rev: null },
    });
    expect(gen.status).toBe(201);
    const stored = await snapshot();
    expect((await sample('b')).status).toBe(200);
    expect(await snapshot()).toEqual(stored);
  });

  it("changes when answers change: A's allergy removes the dishes from every shared cell", async () => {
    await seedRecipes();
    const names = (s: Sample) => s.days.flatMap((d) => d.meals.map((m) => m.name));
    const before = (await (await sample('a')).json()) as Sample;
    expect(names(before).some((n) => n?.includes('amendoim'))).toBe(true);
    await prefsOps('a', [{ op: 'setSensitivity', id: 'peanuts', level: 'allergy' }]);
    for (const who of ['a', 'b'] as const) {
      const after = (await (await sample(who)).json()) as Sample;
      expect(names(after).some((n) => n?.includes('amendoim'))).toBe(false);
    }
  });

  it('is limited per person: the 21st call in a minute is a 429, the other member still passes', async () => {
    expect(SAMPLE_RATE_LIMIT).toEqual({ windowS: 60, max: 20 });
    for (let i = 0; i < SAMPLE_RATE_LIMIT.max; i++) expect((await sample('a')).status).toBe(200);
    const limited = await sample('a');
    expect(limited.status).toBe(429);
    expect(limited.headers.get('cache-control')).toBe('no-store');
    expect(await limited.json()).toEqual({ code: 'RATE_LIMITED' });
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
    expect((await sample('b')).status).toBe(200);
  }, 60_000);

  it('fails closed on an invalid stored prefs doc of the other member (500, codes only)', async () => {
    await seedRecipes();
    await t.query(
      `insert into food_prefs (person_id, doc, rev) values ('${hh.ids.personA}', '{"v":1,"sensitivities":"§"}', 3)`,
    );
    const before = await snapshot();
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const res = await sample('b');
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'internal' });
    expect(await snapshot()).toEqual(before);
    const lines = log.mock.calls.map((c) => c.map(String).join(' '));
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toContain('§');
  });

  it("privacy: A's prefs without effect on picks give B a byte-identical body; C is unaffected", async () => {
    await seedRecipes();
    await addRecipe(recipe('Arroz de C'), 'c');
    const bBefore = await (await sample('b')).text();
    const cBefore = await (await sample('c')).text();
    // An allergen no recipe has, onboarding status, a rating of an unknown ref.
    await prefsOps('a', [
      { op: 'setSensitivity', id: 'sesame', level: 'allergy' },
      { op: 'setOnboarding', status: 'skipped' },
      { op: 'rate', ref: '00000000-0000-4000-8000-000000000000', rating: 'pass' },
    ]);
    expect(await (await sample('b')).text()).toBe(bBefore);
    expect(await (await sample('c')).text()).toBe(cBefore);
    expect(bBefore).not.toContain('sesame');
  });

  it("a one-person household sees its own cells, and none of another household's dishes", async () => {
    await seedRecipes();
    for (const name of ['Arroz de C', 'Massa de C', 'Sopa de C'])
      await addRecipe(recipe(name), 'c');
    const body = (await (await sample('c')).json()) as Sample;
    expect(body.people).toBe(1);
    const meals = body.days.flatMap((d) => d.meals);
    expect(meals.length).toBeGreaterThan(0);
    expect(meals.some((m) => m.name !== null)).toBe(true);
    for (const m of meals) if (m.name !== null) expect(m.name).toMatch(/ de C$/);
    expect(body.known).toBeGreaterThan(0);
  });

  /** Lunches shared; every dinner is `who`'s alone; some dishes fit only those dinners. */
  async function seedLoneDinners(who: 'a' | 'b') {
    await outForDinner(who === 'a' ? 'b' : 'a');
    const proteins = ['none', 'fish', 'poultry', 'eggs', 'legumes', 'redMeat', 'pork', 'none'];
    for (const [i, name] of [
      'Um',
      'Dois',
      'Três',
      'Quatro',
      'Cinco',
      'Seis',
      'Sete',
      'Oito',
    ].entries())
      await addRecipe(recipe(`Arroz ${name}`, { protein: proteins[i] }));
    for (const name of ['Um', 'Dois', 'Três', 'Quatro'])
      await addRecipe(
        recipe(`Jantar de amendoim ${name}`, {
          meals: ['dinner'],
          totalMinutes: 10,
          activeMinutes: 5,
          tags: ['rice', 'spicy'],
          ingredients: [
            { key: 'arroz', name: 'Arroz cozido', qty: 200, unit: 'g' },
            { key: 'amendoim', name: 'Amendoim', qty: 30, unit: 'g', contains: ['peanuts'] },
          ],
        }),
      );
  }

  for (const [who, other] of [
    ['a', 'b'],
    ['b', 'a'],
  ] as const) {
    it(`privacy: ${who.toUpperCase()}'s allergy and avoids touching only their own lone cells give ${other.toUpperCase()} a byte-identical body`, async () => {
      await seedLoneDinners(who);
      const before = await (await sample(other)).text();
      const mine = (await (await sample(who)).json()) as Sample;
      // The dinner-only dishes never reach a shared cell, so they never show.
      expect(JSON.stringify(mine)).not.toContain('amendoim');
      await prefsOps(who, [
        { op: 'setSensitivity', id: 'peanuts', level: 'allergy' },
        { op: 'setAvoidTag', tag: 'spicy', avoid: true },
      ]);
      expect(await (await sample(other)).text()).toBe(before);
      expect(await (await sample(who)).text()).toBe(before);
    });
  }
});
