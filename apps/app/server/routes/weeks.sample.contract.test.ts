/**
 * Spec 028g AC15 contract: `GET /api/weeks/sample` is a dry run of generate for next Monday. PGlite
 * with synthetic H1 (A owner, B partner) and H2 (C); synthetic recipes and a synthetic bank
 * (`weekBank`) only. Covers the shape and the shared-cells-only projection, `empty`, the keyed seed
 * (ADR-110), the snapshot equality of every table (nothing stored), the per-person rate limit, A's
 * hard exclusions, the household/new split, the fail-closed paths and twin runs in both directions
 * that give the reader byte-identical bodies after private writes that remove only unshown dishes.
 */
import { type FoodPrefsOp, hashString, type WeekCheck } from '@prato/domain';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SAMPLE_RATE_LIMIT } from '../db/mcp-principal.ts';
import { createTestDb, type TestDb } from '../db/test/pglite.ts';
import { foodReference } from '../foods/catalog.ts';
import { api, type Household, seedLinkedHouseholds } from '../http/test/api.ts';
import { prepareRecipe, type PreparedRecipe } from '../recipes/store.ts';
import { keyedSampleSeed } from '../weeks/service.ts';

/** `checkAll` can be made to fail, to show the sample fails closed (N1). */
const stub = vi.hoisted(() => ({ failCheck: false }));
vi.mock('@prato/domain', async (importOriginal) => {
  const d = await importOriginal<typeof import('@prato/domain')>();
  return {
    ...d,
    checkAll: (...args: Parameters<typeof d.checkAll>): WeekCheck =>
      stub.failCheck
        ? { shared: [{ key: 'x', code: 'unknownRecipe' }], personal: {} }
        : d.checkAll(...args),
  };
});

// Wednesday 2026-03-04 in Lisbon: next week starts Monday 03-09.
const NOW = new Date('2026-03-04T10:00:00Z');
const NEXT = '2026-03-09';

let t: TestDb;
let hh: Household;
let seeds = 0;

const prepared = (content: unknown): PreparedRecipe => {
  const p = prepareRecipe(content, foodReference());
  if (!p.ok) throw new Error('prepare failed');
  return p;
};

beforeEach(async () => {
  seeds = 0;
  stub.failCheck = false;
  t = await createTestDb();
  // A different generate seed on every call: the sample must never depend on it.
  hh = await seedLinkedHouseholds(t.db, {
    app: { clock: () => NOW, newSeed: () => ++seeds, weekBank: () => BANK },
  });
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

/**
 * Synthetic bank ideas (new dishes): one plain, and one each with fish, milk, gluten and tomato.
 * A new dish scores a whole point below a household dish of the same effort (more than the jitter
 * range), so next to enough household dishes no idea is ever shown.
 */
const idea = (name: string, food?: string) =>
  prepared(
    recipe(name, {
      totalMinutes: 20,
      ingredients: [
        { key: 'arroz', name: 'Arroz cozido', qty: 200, unit: 'g' },
        ...(food ? [{ key: 'extra', name: food, qty: 100, unit: 'g' }] : []),
      ],
    }),
  );
const BANK: ReadonlyMap<string, PreparedRecipe> = new Map([
  ['ideia-simples', idea('Ideia simples')],
  ['ideia-pescada', idea('Ideia de pescada', 'Pescada cozida')],
  ['ideia-queijo', idea('Ideia de queijo', 'Queijo fresco')],
  ['ideia-massa', idea('Ideia de massa', 'Massa cozida')],
  ['ideia-tomate', idea('Ideia de tomate', 'Tomate')],
]);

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

/**
 * Every table of the public schema, rows in a stable order; only the rate-limit counter (which the
 * sample bumps by design) is left out.
 */
async function snapshot() {
  const tables = await t.query<{ table_name: string }>(
    `select table_name from information_schema.tables
     where table_schema = 'public' and table_type = 'BASE TABLE' order by table_name`,
  );
  const out: Record<string, string[]> = {};
  for (const { table_name: name } of tables) {
    if (name === 'auth_rate_limit') continue;
    const rows = await t.query(`select * from "${name}"`);
    out[name] = rows.map((r) => JSON.stringify(r)).sort();
  }
  return out;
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

  it('is the same on every call and for both members: one keyed seed per household and week', async () => {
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
    // Onboarding status and a rating of an unknown ref (allergies: the twins below).
    await prefsOps('a', [
      { op: 'setOnboarding', status: 'skipped' },
      { op: 'rate', ref: '00000000-0000-4000-8000-000000000000', rating: 'pass' },
    ]);
    expect(await (await sample('b')).text()).toBe(bBefore);
    expect(await (await sample('c')).text()).toBe(cBefore);
  });

  /** Twelve household dishes: enough that no bank idea is ever needed on a shared cell. */
  async function seedTwinRecipes() {
    for (let i = 1; i <= 12; i++) await addRecipe(recipe(`Arroz ${String(i)}`));
  }

  /**
   * Private writes whose only effect on the planner is to remove candidates the sample never
   * shows (the bank ideas with fish, milk, gluten and tomato, the plain idea), or none at all.
   */
  const TWIN_WRITES: readonly (readonly [string, FoodPrefsOp])[] = [
    ['fish allergy', { op: 'setSensitivity', id: 'fish', level: 'allergy' }],
    ['milk allergy', { op: 'setSensitivity', id: 'milk', level: 'allergy' }],
    ['gluten allergy', { op: 'setSensitivity', id: 'gluten', level: 'allergy' }],
    ['exclude tomate', { op: 'setExcludedFood', foodId: 'tomate', excluded: true }],
    ['exclude an unused food', { op: 'setExcludedFood', foodId: 'bolacha-maria', excluded: true }],
    ['pass on an unshown idea', { op: 'rate', ref: 'bank:ideia-simples', rating: 'pass' }],
    ['personal slots', { op: 'setPersonalSlots', slots: ['breakfast', 'afternoonSnack'] }],
    ['smallOk cap without a smallOk sensitivity', { op: 'setSmallOkCap', cap: 1 }],
  ];

  for (const [writer, reader] of [
    ['a', 'b'],
    ['b', 'a'],
  ] as const) {
    it(`twins: ${writer.toUpperCase()}'s private writes that remove only unshown dishes leave ${reader.toUpperCase()}'s body byte-identical`, async () => {
      await seedTwinRecipes();
      const before = await (await sample(reader)).text();
      const shown = (JSON.parse(before) as Sample).days.flatMap((d) => d.meals);
      // Premise: shared cells are shown, all household dishes, no idea.
      expect(shown.length).toBeGreaterThan(0);
      expect(shown.every((m) => m.name?.startsWith('Arroz '))).toBe(true);
      expect(await (await sample(writer)).text()).toBe(before);
      for (const [what, op] of TWIN_WRITES) {
        await prefsOps(writer, [op]);
        expect(await (await sample(reader)).text(), what).toBe(before);
      }
      expect(await (await sample(writer)).text()).toBe(before);
    });
  }

  it('pins the household/new split: known counts distinct household dishes, new distinct ideas', async () => {
    // Five household dishes cannot fill every shared cell (two fresh cooks each): ideas join.
    for (const name of ['Arroz um', 'Arroz dois', 'Arroz três', 'Arroz quatro', 'Arroz cinco'])
      await addRecipe(recipe(name));
    const body = (await (await sample('a')).json()) as Sample;
    const names = body.days.flatMap((d) => d.meals.flatMap((m) => (m.name ? [m.name] : [])));
    const house = new Set(names.filter((n) => n.startsWith('Arroz ')));
    const ideas = new Set(names.filter((n) => n.startsWith('Ideia ')));
    expect(house.size + ideas.size).toBe(new Set(names).size);
    expect(ideas.size).toBeGreaterThan(0);
    expect(body.known).toBe(house.size);
    expect(body.new).toBe(ideas.size);
    expect(body.new).toBeLessThanOrEqual(2);
  });

  it('fails closed when the draft fails checkAll (500, nothing stored)', async () => {
    await seedRecipes();
    const before = await snapshot();
    stub.failCheck = true;
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const res = await sample('a');
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'internal' });
    expect(log).toHaveBeenCalledTimes(1);
    expect(await snapshot()).toEqual(before);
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

describe('keyedSampleSeed (028g, ADR-110)', () => {
  const KEY = 'k'.repeat(32);
  it('is stable per household and week, and keyed: not the public hash, not another key', () => {
    const seed = keyedSampleSeed(KEY);
    const v = seed('h-1', NEXT);
    expect(seed('h-1', NEXT)).toBe(v);
    expect(Number.isInteger(v) && v >= 0 && v <= 0xffffffff).toBe(true);
    expect(seed('h-2', NEXT)).not.toBe(v);
    expect(seed('h-1', '2026-03-16')).not.toBe(v);
    expect(keyedSampleSeed('j'.repeat(32))('h-1', NEXT)).not.toBe(v);
    expect(v).not.toBe(hashString(`sample:${NEXT}`));
  });
});
