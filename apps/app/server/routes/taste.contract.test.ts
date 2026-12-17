/**
 * Spec 028e contract (AC12, ADR-110): `GET /api/me/taste/deck`, the caller's own taste deck. PGlite
 * with synthetic H1 (A owner, B partner) and H2 (C), and a synthetic bank injected through
 * `weekBank`. The deck never lists a hard hit for the caller, never depends on the other member's
 * prefs, and never carries a sensitivity, food id, rating or step.
 */
import { bankRef, DECK_SIZE, type FoodPrefsOp } from '@prato/domain';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb, type TestDb } from '../db/test/pglite.ts';
import { foodReference } from '../foods/catalog.ts';
import { api, type Household, seedLinkedHouseholds } from '../http/test/api.ts';
import { prepareRecipe, type PreparedRecipe } from '../recipes/store.ts';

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
const withIngredient = (ing: Record<string, unknown>) => ({
  ingredients: [{ key: 'arroz', name: 'Arroz cozido', qty: 200, unit: 'g' }, ing],
});
const PEANUT = withIngredient({
  key: 'amendoim',
  name: 'Amendoim',
  qty: 30,
  unit: 'g',
  contains: ['peanuts'],
});
const TOMATO = withIngredient({
  key: 'tomate',
  name: 'Tomate',
  qty: 100,
  unit: 'g',
  foodId: 'tomate',
});

const prepared = (content: unknown): PreparedRecipe => {
  const p = prepareRecipe(content, foodReference());
  if (!p.ok) throw new Error('prepare failed');
  return p;
};

/** Synthetic bank: two plain ideas, one with peanuts, one named like a house dish, one adopted. */
const BANK: ReadonlyMap<string, PreparedRecipe> = new Map([
  ['ideia-zeta', prepared(recipe('Zeta ideia', { totalMinutes: 30 }))],
  ['ideia-alfa', prepared(recipe('Alfa ideia'))],
  ['ideia-amendoim', prepared(recipe('Ideia de amendoim', PEANUT))],
  ['ideia-arroz', prepared(recipe('Arroz um'))],
  ['ideia-adotada', prepared(recipe('Ideia adotada'))],
]);

let t: TestDb;
let hh: Household;
beforeEach(async () => {
  t = await createTestDb();
  hh = await seedLinkedHouseholds(t.db, { app: { weekBank: () => BANK } });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await t.close();
});

type Who = 'a' | 'b' | 'c';
const appOf = (who: Who) => (who === 'c' ? hh.hc.app : hh.h.app);
const deck = (who: Who) =>
  api(appOf(who), 'GET', '/api/me/taste/deck', { cookie: hh.cookies[who] });

interface Card {
  ref: string;
  name: string;
  totalMinutes: number;
  tags: string[];
  origin: 'house' | 'idea';
}
async function cardsOf(who: Who): Promise<{ cards: Card[]; left: number }> {
  const res = await deck(who);
  expect(res.status).toBe(200);
  return (await res.json()) as { cards: Card[]; left: number };
}

async function addRecipe(content: unknown, who: Who = 'a'): Promise<string> {
  const res = await api(appOf(who), 'POST', '/api/recipes', {
    cookie: hh.cookies[who],
    body: { content },
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

async function prefsOps(who: Who, ops: readonly FoodPrefsOp[]) {
  const res = await api(appOf(who), 'POST', '/api/me/food-prefs/ops', {
    cookie: hh.cookies[who],
    body: { ops },
  });
  expect(res.status).toBe(200);
}

interface Seeded {
  arroz: string;
  bacalhau: string;
  peanut: string;
  tomato: string;
  archived: string;
  adopted: string;
}
async function seed(): Promise<Seeded> {
  const arroz = await addRecipe(recipe('Arroz um'));
  const bacalhau = await addRecipe(recipe('Bacalhau sintético', { protein: 'fish' }));
  const peanut = await addRecipe(recipe('Caril de amendoim', PEANUT));
  const tomato = await addRecipe(recipe('Arroz de tomate', TOMATO));
  const archived = await addRecipe(recipe('Prato arquivado'));
  await t.query(`update recipe set archived_at = now() where id = '${archived}'`);
  const [row] = await t.query<{ id: string }>(
    `insert into recipe (household_id, content, name_key, origin, bank_id)
     values ('${hh.ids.h1}', '${JSON.stringify(BANK.get('ideia-adotada')?.content)}'::jsonb,
             'ideia adotada', 'bank', 'ideia-adotada') returning id`,
  );
  return { arroz, bacalhau, peanut, tomato, archived, adopted: row?.id ?? '' };
}

describe('AC12 GET /api/me/taste/deck', () => {
  it('house dishes by name, then ideas by name; no-store; archived, adopted and same-name ideas left out', async () => {
    const s = await seed();
    const res = await deck('a');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = (await res.json()) as { cards: Card[]; left: number };
    expect(body.cards.map((c) => [c.name, c.origin])).toEqual([
      ['Arroz de tomate', 'house'],
      ['Arroz um', 'house'],
      ['Bacalhau sintético', 'house'],
      ['Caril de amendoim', 'house'],
      ['Ideia adotada', 'house'],
      ['Alfa ideia', 'idea'],
      ['Ideia de amendoim', 'idea'],
      ['Zeta ideia', 'idea'],
    ]);
    expect(body.left).toBe(8);
    expect(body.cards[1]).toEqual({
      ref: s.arroz,
      name: 'Arroz um',
      totalMinutes: 20,
      tags: ['rice'],
      origin: 'house',
    });
    expect(body.cards[7]).toEqual({
      ref: bankRef('ideia-zeta'),
      name: 'Zeta ideia',
      totalMinutes: 30,
      tags: ['rice'],
      origin: 'idea',
    });
    // Keys only: no contains, fits, ratings or steps.
    for (const c of body.cards)
      expect(Object.keys(c).sort()).toEqual(['name', 'origin', 'ref', 'tags', 'totalMinutes']);
  });

  it('never lists a hard hit for the caller: an allergy, an excluded food or a pass (and its alias)', async () => {
    const s = await seed();
    await prefsOps('a', [
      { op: 'setSensitivity', id: 'peanuts', level: 'allergy' },
      { op: 'setExcludedFood', foodId: 'tomate', excluded: true },
      { op: 'rate', ref: bankRef('ideia-adotada'), rating: 'pass' },
      { op: 'rate', ref: s.bacalhau, rating: 'like' },
    ]);
    const { cards, left } = await cardsOf('a');
    expect(cards.map((c) => c.name)).toEqual(['Arroz um', 'Alfa ideia', 'Zeta ideia']);
    expect(left).toBe(3);
    // A smallOk intolerance is not a hard hit: the dish stays.
    await prefsOps('a', [{ op: 'setSensitivity', id: 'peanuts', level: 'smallOk' }]);
    expect((await cardsOf('a')).cards.map((c) => c.ref)).toContain(s.peanut);
  });

  it("a rated idea's adopted copy is rated too (alias), and a rating takes the card out", async () => {
    const s = await seed();
    await prefsOps('a', [{ op: 'rate', ref: s.adopted, rating: 'love' }]);
    expect((await cardsOf('a')).cards.map((c) => c.ref)).not.toContain(s.adopted);
    await prefsOps('a', [{ op: 'rate', ref: bankRef('ideia-alfa'), rating: 'like' }]);
    const after = await cardsOf('a');
    expect(after.cards.map((c) => c.ref)).not.toContain(bankRef('ideia-alfa'));
    expect(after.left).toBe(6);
  });

  it(`returns at most ${String(DECK_SIZE)} cards and counts every one left`, async () => {
    for (let i = 0; i < 24; i++) await addRecipe(recipe(`Prato ${String(i).padStart(2, '0')}`));
    const { cards, left } = await cardsOf('a');
    expect(cards).toHaveLength(DECK_SIZE);
    expect(left).toBe(24 + BANK.size);
    expect(cards.every((c) => c.origin === 'house')).toBe(true);
  });

  it('a stored prefs doc that fails to load is a 500 logged as codes only', async () => {
    await seed();
    await t.query(
      `insert into food_prefs (person_id, doc, rev) values ('${hh.ids.personA}', '{"v":1,"x":"§"}', 1)`,
    );
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const res = await deck('a');
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'internal' });
    for (const l of log.mock.calls.map((c) => c.map(String).join(' ')))
      expect(l).toMatch(/^prefs_doc_invalid(:[a-zA-Z]+)+$/);
    // The other member's deck never reads A's row.
    expect((await deck('b')).status).toBe(200);
  });

  it('skips a stored recipe whose content is JSON null (or any invalid content) instead of failing', async () => {
    await seed();
    await t.query(
      `insert into recipe (household_id, content, name_key, origin)
       values ('${hh.ids.h1}', 'null'::jsonb, 'nulo', 'own'),
              ('${hh.ids.h1}', '{"v":1}'::jsonb, 'sem nome', 'own')`,
    );
    const { cards, left } = await cardsOf('a');
    expect(cards.map((c) => c.name)).toEqual([
      'Arroz de tomate',
      'Arroz um',
      'Bacalhau sintético',
      'Caril de amendoim',
      'Ideia adotada',
      'Alfa ideia',
      'Ideia de amendoim',
      'Zeta ideia',
    ]);
    expect(left).toBe(8);
  });

  it('answers 401 without a session', async () => {
    const res = await api(hh.h.app, 'GET', '/api/me/taste/deck', {});
    expect(res.status).toBe(401);
  });
});

describe('Privacy (028e)', () => {
  it.each<'a' | 'b'>(['a', 'b'])(
    "the other member's deck is byte-identical whatever %s stores, and holds none of their choices",
    async (rater) => {
      const reader = rater === 'a' ? 'b' : 'a';
      const s = await seed();
      const before = await (await deck(reader)).text();
      await prefsOps(rater, [
        { op: 'setSensitivity', id: 'peanuts', level: 'allergy' },
        { op: 'setExcludedFood', foodId: 'tomate', excluded: true },
        { op: 'rate', ref: s.arroz, rating: 'pass' },
        { op: 'rate', ref: bankRef('ideia-zeta'), rating: 'love' },
        { op: 'setOnboarding', status: 'skipped' },
      ]);
      const after = await (await deck(reader)).text();
      expect(after).toBe(before);
      expect(after).not.toMatch(/peanuts|allergy|"pass"|"love"|skipped|excluded/);
      // Not vacuous: the rater's own deck does change.
      expect(await (await deck(rater)).text()).not.toBe(before);
    },
  );

  it("C (another household) sees only C's own dishes and the bank, never H1's", async () => {
    await seed();
    await addRecipe(recipe('Prato da C'), 'c');
    const { cards } = await cardsOf('c');
    expect(cards.filter((c) => c.origin === 'house').map((c) => c.name)).toEqual(['Prato da C']);
    expect(cards.map((c) => c.name)).not.toContain('Bacalhau sintético');
    // C's house has no "Arroz um", so that idea is offered to C.
    expect(cards.map((c) => c.ref)).toContain(bankRef('ideia-arroz'));
  });

  it('the route takes no person id: a query parameter changes nothing', async () => {
    await seed();
    const own = await (await deck('b')).text();
    const res = await api(hh.h.app, 'GET', `/api/me/taste/deck?personId=${hh.ids.personA}`, {
      cookie: hh.cookies.b,
    });
    expect(await res.text()).toBe(own);
  });
});
