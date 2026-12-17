/**
 * Spec 027d/027e contract (ADR-109): bank ideas in "Gerar semana" on pglite with synthetic H1 (A
 * owner, B partner) and H2 (C), and a synthetic 6-entry bank injected through `weekBank`. Covers
 * AC6 generation (strict novelty, no copy), AC7 the view, AC8 the swap gate, AC9–AC11 adoption on
 * approval and AC12 recency, plus the privacy boundary (twin runs, H2, logs).
 */
import {
  bankIdOf,
  type GenerateResult,
  loadWeekDoc,
  type PlannerInput,
  type WeekDoc,
} from '@prato/domain';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseWeekBody } from '../../src/week/api.ts';
import {
  markStrings,
  SYNTHETIC_PLAN,
} from '../../../../packages/domain/test/arbitraries/plan-rules.ts';
import { scopedDb, type ScopedDb } from '../db/scoped.ts';
import { seedActivePlan } from '../db/test/plan-rules.ts';
import { createTestDb, type TestDb } from '../db/test/pglite.ts';
import { scopeForPerson } from '../db/test/scope.ts';
import { foodReference } from '../foods/catalog.ts';
import { api, seedLinkedHouseholds, type Household } from '../http/test/api.ts';
import { preparedBank } from '../recipes/bank.ts';
import {
  insertRecipe,
  prepareRecipe,
  type PreparedRecipe,
  RECIPE_LIMIT,
} from '../recipes/store.ts';
import { approve as approveWeek, type WeekDeps } from '../weeks/service.ts';

/** Every `generateWeek` input the server builds, to check the pool, novelty and `recent`. */
const spy = vi.hoisted(() => ({ inputs: [] as unknown[] }));
vi.mock('@prato/domain', async (importOriginal) => {
  const d = await importOriginal<typeof import('@prato/domain')>();
  return {
    ...d,
    generateWeek: (input: Parameters<typeof d.generateWeek>[0]): GenerateResult => {
      spy.inputs.push(input);
      return d.generateWeek(input);
    },
  };
});

// Wednesday 2026-03-04 in Lisbon: this week starts Monday 03-02, next week 03-09.
const NOW = new Date('2026-03-04T10:00:00Z');
const TODAY = '2026-03-04';
const THIS = '2026-03-02';
const NEXT = '2026-03-09';
const MARK = '§';
const SEED = 2;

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

const prepared = (content: unknown): PreparedRecipe => {
  const p = prepareRecipe(content, foodReference());
  if (!p.ok) throw new Error('prepare failed');
  return p;
};

/** Synthetic bank: four ideas, one the house removed (archived copy), one named like an own dish. */
const SYNTHETIC_BANK: ReadonlyMap<string, PreparedRecipe> = new Map([
  ['ideia-um', prepared(recipe('Ideia um', { totalMinutes: 25 }))],
  ['ideia-dois', prepared(recipe('Ideia dois'))],
  ['ideia-tres', prepared(recipe('Ideia três'))],
  ['ideia-quatro', prepared(recipe('Ideia quatro'))],
  ['ideia-removida', prepared(recipe('Ideia removida'))],
  ['arroz-um', prepared(recipe('Arroz um'))],
]);
const NEVER = ['bank:ideia-removida', 'bank:arroz-um'];

let bank: ReadonlyMap<string, PreparedRecipe> = SYNTHETIC_BANK;
let t: TestDb;
let hh: Household;
let seed = SEED;

beforeEach(async () => {
  t = await createTestDb();
  seed = SEED;
  bank = SYNTHETIC_BANK;
  spy.inputs = [];
  hh = await seedLinkedHouseholds(t.db, {
    app: { clock: () => NOW, newSeed: () => seed, weekBank: () => bank },
  });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await t.close();
});

interface Who {
  app: Household['h']['app'];
  cookie: string;
}
const a = (): Who => ({ app: hh.h.app, cookie: hh.cookies.a });
const b = (): Who => ({ app: hh.h.app, cookie: hh.cookies.b });
const c = (): Who => ({ app: hh.hc.app, cookie: hh.cookies.c });

interface Week {
  rev: number;
  recipes: Record<string, { name: string; totalMinutes: number; bankId?: string }>;
  meals: { key: string; kind: string; recipeId?: string | null }[];
  mine: { meals: { key: string; recipeId: string | null }[]; fits: Record<string, unknown> };
}
interface Body {
  week: Week | null;
  adopted?: number;
}

async function addOwn(name: string, who: Who = a(), over: Record<string, unknown> = {}) {
  const res = await api(who.app, 'POST', '/api/recipes', {
    cookie: who.cookie,
    body: { content: recipe(name, over) },
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

async function seedRecipes(who: Who = a(), known = 5): Promise<void> {
  for (const name of ['Arroz um', 'Arroz dois', 'Arroz três', 'Arroz quatro', 'Arroz cinco'].slice(
    0,
    known,
  ))
    await addOwn(name, who);
  await addOwn('Torrada', who, { meals: ['lunch'], tags: ['breakfast', 'snack'] });
  // The house added "Ideia removida" from "Ideias" once and removed it again.
  await t.query(
    `insert into recipe (household_id, content, name_key, origin, bank_id, archived_at)
     values ('${hh.ids.h1}', '${JSON.stringify(SYNTHETIC_BANK.get('ideia-removida')?.content)}'::jsonb,
             'ideia removida', 'bank', 'ideia-removida', now())`,
  );
}

const get = (who: Who, start = THIS) =>
  api(who.app, 'GET', `/api/weeks/${start}`, { cookie: who.cookie });
const generate = (who: Who, rev: number | null, start = THIS) =>
  api(who.app, 'POST', `/api/weeks/${start}/generate`, { cookie: who.cookie, body: { rev } });
const approve = (who: Who, rev: number, approved = true, start = THIS) =>
  api(who.app, 'POST', `/api/weeks/${start}/approve`, {
    cookie: who.cookie,
    body: { rev, approved },
  });
const optionsOf = (who: Who, key: string) =>
  api(who.app, 'GET', `/api/weeks/${THIS}/meals/${encodeURIComponent(key)}/options`, {
    cookie: who.cookie,
  });
const patch = (who: Who, key: string, recipeId: string, rev: number) =>
  api(who.app, 'PATCH', `/api/weeks/${THIS}/meals/${encodeURIComponent(key)}`, {
    cookie: who.cookie,
    body: { recipeId, rev },
  });
const body = async (res: Response) => (await res.json()) as Body;
const week = async (res: Response): Promise<Week> => {
  const w = (await body(res)).week;
  if (!w) throw new Error('no week');
  return w;
};
async function generated(who: Who = a(), start = THIS): Promise<Week> {
  const res = await generate(who, null, start);
  expect(res.status).toBe(201);
  return week(res);
}

const recipeRows = () =>
  t.query<{
    id: string;
    household_id: string;
    content: unknown;
    name_key: string;
    origin: string;
    bank_id: string | null;
    rev: number;
    archived_at: unknown;
  }>(
    `select id, household_id, content, name_key, origin, bank_id, rev, archived_at
     from recipe order by id`,
  );
const personRows = () =>
  t.query(`select person_id, week_plan_id, doc, rev from week_plan_person order by person_id`);
async function storedDoc(start = THIS): Promise<WeekDoc> {
  const [row] = await t.query<{ doc: unknown }>(
    `select doc from week_plan where household_id = '${hh.ids.h1}' and start = '${start}'`,
  );
  const loaded = loadWeekDoc(row?.doc, [hh.ids.personA, hh.ids.personB]);
  if (!loaded.ok) throw new Error('stored doc invalid');
  return loaded.value;
}
const refsOf = (doc: Pick<WeekDoc, 'meals'>) =>
  doc.meals.flatMap((m) => (m.recipeId !== null && bankIdOf(m.recipeId) !== null ? [m] : []));

/**
 * Generates this week (A) and checks it holds at least one ref. Whether a seed's week holds ideas
 * also depends on the (random) recipe ids, so it tries a few seeds and keeps the first that does.
 */
async function withRefs(start = THIS): Promise<{ week: Week; doc: WeekDoc; refs: string[] }> {
  let found: { week: Week; doc: WeekDoc; refs: string[] } | undefined;
  for (const s of [SEED, 3, 4, 5, 6, 7, 8, 9]) {
    seed = s;
    const res = await generate(a(), (await storedRev(start)) ?? null, start);
    expect(res.status).toBe(201);
    const w = await week(res);
    const doc = await storedDoc(start);
    const refs = [...new Set(refsOf(doc).flatMap((m) => m.recipeId ?? []))].sort();
    found = { week: w, doc, refs };
    if (refs.length > 0) break;
  }
  expect(found?.refs.length).toBeGreaterThan(0);
  if (!found) throw new Error('no week');
  return found;
}

describe('AC6 generate: bank candidates under strict novelty, no copy', () => {
  it('proposes at most 2 ideas, on shared cells only, never a removed or same-name one', async () => {
    await seedRecipes();
    let total = 0;
    for (const s of [SEED, 1, 2, 3, 4, 5]) {
      seed = s;
      const res = await generate(a(), (await storedDocRev()) ?? null);
      expect(res.status).toBe(201);
      const doc = await storedDoc();
      const refs = refsOf(doc);
      total += refs.length;
      expect(new Set(refs.map((m) => m.recipeId)).size).toBeLessThanOrEqual(2);
      for (const m of refs) {
        expect(m.kind).toBe('shared');
        expect(NEVER).not.toContain(m.recipeId);
      }
      const input = spy.inputs.at(-1) as PlannerInput;
      expect(input.novelty).toEqual({ maxNew: 2, strict: true });
      const ids = input.recipes.map((r) => r.id);
      expect(ids.filter((id) => id.startsWith('bank:')).sort()).toEqual([
        'bank:ideia-dois',
        'bank:ideia-quatro',
        'bank:ideia-tres',
        'bank:ideia-um',
      ]);
      expect(input.recipes.filter((r) => r.id.startsWith('bank:')).every((r) => !r.known)).toBe(
        true,
      );
      expect(input.recipes.filter((r) => r.known)).toHaveLength(6);
    }
    expect(total).toBeGreaterThan(0);
  });

  it('generate, GET, options, swapping an idea away and regenerate write no recipe row', async () => {
    await seedRecipes();
    const before = await recipeRows();
    const { week: w, doc } = await withRefs();
    expect((await get(a())).status).toBe(200);
    expect((await get(b())).status).toBe(200);
    const cell = refsOf(doc)[0];
    if (!cell) throw new Error('no ref');
    const opts = await optionsOf(a(), cell.key);
    expect(opts.status).toBe(200);
    const [first] = ((await opts.json()) as { options: { id: string }[] }).options;
    if (!first) throw new Error('no option');
    const swapped = await patch(a(), cell.key, first.id, w.rev);
    expect(swapped.status).toBe(200);
    expect((await generate(a(), w.rev + 1)).status).toBe(201);
    expect(await recipeRows()).toEqual(before);
  });

  it('the bank alone never makes a week: zero own recipes is 409 NO_RECIPES', async () => {
    const res = await generate(a(), null);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ code: 'NO_RECIPES' });
    expect(await t.query('select id from week_plan')).toEqual([]);
    expect(await recipeRows()).toEqual([]);
  });

  it('with an empty bank (the app default) no ref is ever proposed', async () => {
    bank = new Map();
    await seedRecipes();
    await generated();
    expect(refsOf(await storedDoc())).toEqual([]);
  });
});

describe('028d novelty level: Rotina "Receitas novas" sets the planner cap', () => {
  const setNovelty = (who: Who, level: unknown) =>
    api(who.app, 'POST', '/api/household/context/ops', {
      cookie: who.cookie,
      body: { ops: [{ op: 'setNovelty', level }] },
    });

  it('either member sets it; `none` proposes no idea, `adventurous` lifts the cap to 3', async () => {
    await seedRecipes();
    const set = await setNovelty(b(), 'none');
    expect(set.status).toBe(200);
    expect(((await set.json()) as { context: { novelty?: string } }).context.novelty).toBe('none');
    for (const s of [SEED, 1, 2, 3]) {
      seed = s;
      expect((await generate(a(), (await storedDocRev()) ?? null)).status).toBe(201);
      expect(refsOf(await storedDoc())).toEqual([]);
      expect((spy.inputs.at(-1) as PlannerInput).novelty).toEqual({ maxNew: 0, strict: true });
    }
    expect((await setNovelty(a(), 'usual')).status).toBe(200);
    await generate(a(), (await storedDocRev()) ?? null);
    expect((spy.inputs.at(-1) as PlannerInput).novelty).toEqual({ maxNew: 1, strict: true });
    expect(new Set(refsOf(await storedDoc()).map((m) => m.recipeId)).size).toBeLessThanOrEqual(1);
    expect((await setNovelty(a(), 'adventurous')).status).toBe(200);
    await generate(a(), (await storedDocRev()) ?? null);
    expect((spy.inputs.at(-1) as PlannerInput).novelty).toEqual({ maxNew: 3, strict: true });
  });

  it("an unknown level is a 400 and changes nothing; C never sees H1's level", async () => {
    const res = await setNovelty(a(), 'wild');
    expect(res.status).toBe(400);
    const ctxOf = async (who: Who) =>
      (
        (await (
          await api(who.app, 'GET', '/api/household/context', { cookie: who.cookie })
        ).json()) as { context: { novelty?: string } }
      ).context;
    expect(await ctxOf(a())).not.toHaveProperty('novelty');
    expect((await setNovelty(a(), 'none')).status).toBe(200);
    expect((await ctxOf(b())).novelty).toBe('none');
    expect(await ctxOf(c())).not.toHaveProperty('novelty');
  });
});

describe('028d novelty level at approval: the adoption cap follows the current level', () => {
  const setNovelty = async (level: string) => {
    const res = await api(a().app, 'POST', '/api/household/context/ops', {
      cookie: a().cookie,
      body: { ops: [{ op: 'setNovelty', level }] },
    });
    expect(res.status).toBe(200);
  };

  /** Generates under the default (`balanced`) level until the week holds 2 distinct ideas. */
  async function twoIdeas(): Promise<{ rev: number; refs: string[] }> {
    // One own dish and a larger bank, so the planner fills its 2 new-idea slots.
    bank = new Map(
      Array.from({ length: 6 }, (_, i) => [
        `nova-${String(i)}`,
        prepared(recipe(`Nova ideia ${String(i)}`)),
      ]),
    );
    await addOwn('Arroz um');
    for (const s of [SEED, 1, 2, 3, 4, 5, 6, 7, 8, 9]) {
      seed = s;
      const res = await generate(a(), (await storedDocRev()) ?? null);
      expect(res.status).toBe(201);
      const refs = [...new Set(refsOf(await storedDoc()).flatMap((m) => m.recipeId ?? []))];
      if (refs.length === 2) return { rev: (await week(res)).rev, refs };
    }
    throw new Error('no seed proposes 2 ideas');
  }
  const copies = async () =>
    (await recipeRows()).filter((r) => r.origin === 'bank' && r.archived_at === null);

  it.each([
    ['none', 0],
    ['usual', 1],
    ['adventurous', 2],
  ] as const)('`%s` at approval adopts %i of 2 ideas; the rest stay refs', async (level, n) => {
    const { rev, refs } = await twoIdeas();
    await setNovelty(level);
    const before = await recipeRows();
    const res = await approve(a(), rev);
    expect(res.status).toBe(200);
    const out = await body(res);
    if (n === 0) expect(out).not.toHaveProperty('adopted');
    else expect(out.adopted).toBe(n);
    expect((await recipeRows()).length - before.length).toBe(n);
    expect(new Set(refsOf(await storedDoc()).map((m) => m.recipeId)).size).toBe(refs.length - n);
  });

  it('raising the level after an approval lets the remaining idea be adopted', async () => {
    const { rev } = await twoIdeas();
    await setNovelty('usual');
    expect((await body(await approve(a(), rev))).adopted).toBe(1);
    expect(await copies()).toHaveLength(1);
    expect((await approve(a(), rev + 1, false)).status).toBe(200);
    await setNovelty('adventurous');
    expect((await body(await approve(a(), rev + 2))).adopted).toBe(1);
    expect(await copies()).toHaveLength(2);
    expect(refsOf(await storedDoc())).toEqual([]);
  });
});

/** The stored rev of this week, or undefined. */
async function storedDocRev(): Promise<number | undefined> {
  const [row] = await t.query<{ rev: number }>(
    `select rev from week_plan where household_id = '${hh.ids.h1}' and start = '${THIS}'`,
  );
  return row?.rev;
}

describe('AC7 view: refs carry bankId and resolve to a copy first', () => {
  it('names a ref with bankId from the prepared bank entry; household dishes have no bankId', async () => {
    await seedRecipes();
    const { week: w, refs } = await withRefs();
    for (const ref of refs) {
      const id = bankIdOf(ref) ?? '';
      const entry = SYNTHETIC_BANK.get(id)?.content;
      expect(w.recipes[ref]).toEqual({
        name: entry?.name,
        totalMinutes: entry?.totalMinutes,
        bankId: id,
      });
    }
    for (const [id, r] of Object.entries(w.recipes))
      if (!id.startsWith('bank:')) expect(r).not.toHaveProperty('bankId');
    // B sees the same names and badges (refs are only on shared cells).
    expect((await week(await get(b()))).recipes).toEqual(w.recipes);
    // The 033c client's parser accepts the body.
    expect(parseWeekBody(await (await get(a())).json())?.recipes).toBeDefined();
  });

  it('flags a bank ref whose entry carries the freezes tag (032d "Do congelador")', async () => {
    await seedRecipes();
    const { refs } = await withRefs();
    const [ref] = refs;
    const id = bankIdOf(ref ?? '') ?? '';
    bank = new Map([
      ...SYNTHETIC_BANK,
      [id, prepared(recipe('Ideia que congela', { tags: ['rice', 'packable', 'freezes'] }))],
    ]);
    const w = await week(await get(a()));
    expect(w.recipes[ref ?? '']).toMatchObject({ bankId: id, freezes: true });
    for (const other of refs.slice(1)) expect(w.recipes[other]).not.toHaveProperty('freezes');
  });

  it('prefers the unarchived copy added from "Ideias" meanwhile; a vanished entry has no name', async () => {
    await seedRecipes();
    const { refs } = await withRefs();
    const [ref] = refs;
    const id = bankIdOf(ref ?? '') ?? '';
    const sdbB = scopedDb(t.db, await scopeForPerson(t.db, hh.ids.personB));
    const copy = await insertRecipe(
      sdbB,
      prepared(recipe('Ideia da casa', { totalMinutes: 45 })),
      'bank',
      id,
    );
    expect(copy.ok).toBe(true);
    const w = await week(await get(a()));
    expect(w.recipes[ref ?? '']).toEqual({ name: 'Ideia da casa', totalMinutes: 45, bankId: id });
    // Entry gone from the bank: the copy still names it; with no copy the cell has no name.
    bank = new Map([...SYNTHETIC_BANK].filter(([k]) => k !== id));
    expect((await week(await get(a()))).recipes[ref ?? '']).toMatchObject({ bankId: id });
    await t.query(`update recipe set archived_at = now() where bank_id = '${id}'`);
    const res = await get(a());
    expect(res.status).toBe(200);
    expect((await week(res)).recipes).not.toHaveProperty(ref ?? '');
  });

  it("a stored ref is known to the viewer's own plan fits", async () => {
    await seedRecipes();
    const sdbA = scopedDb(t.db, await scopeForPerson(t.db, hh.ids.personA));
    await seedActivePlan(sdbA, SYNTHETIC_PLAN, '2026-02-01');
    const { doc } = await withRefs();
    const w = await week(await get(a()));
    const [own] = await t.query<{ doc: { servings: { key: string }[] } }>(
      `select doc from week_plan_person where person_id = '${hh.ids.personA}'`,
    );
    const served = new Set(own?.doc.servings.map((x) => x.key));
    const refKeys = refsOf(doc).flatMap((m) => (served.has(m.key) ? [m.key] : []));
    expect(refKeys.length).toBeGreaterThan(0);
    for (const k of refKeys) expect(w.mine.fits).toHaveProperty([k]);
  });
});

describe('AC8 swap: ideas are never options', () => {
  it('options never list a ref; PATCH to a ref is NOT_AN_OPTION like any unlisted id', async () => {
    await seedRecipes();
    const { week: w, doc } = await withRefs();
    for (const m of doc.meals.filter((x) => x.recipeId !== null).slice(0, 10)) {
      const res = await optionsOf(a(), m.key);
      expect(res.status).toBe(200);
      const ids = ((await res.json()) as { options: { id: string }[] }).options.map((o) => o.id);
      expect(ids.some((id) => id.startsWith('bank:'))).toBe(false);
    }
    const target = doc.meals.find((m) => m.kind === 'shared' && m.recipeId !== null);
    if (!target) throw new Error('no cell');
    const toRef = await patch(a(), target.key, 'bank:ideia-dois', w.rev);
    const unlisted = await patch(a(), target.key, '00000000-0000-4000-8000-000000000000', w.rev);
    expect(toRef.status).toBe(409);
    expect(await toRef.text()).toBe(await unlisted.text());
  });

  it('swapping an idea away answers undo: false and writes no recipe row', async () => {
    await seedRecipes();
    const { week: w, doc } = await withRefs();
    const before = await recipeRows();
    const cell = refsOf(doc)[0];
    if (!cell) throw new Error('no ref');
    const opts = (await (await optionsOf(a(), cell.key)).json()) as { options: { id: string }[] };
    const res = await patch(a(), cell.key, opts.options[0]?.id ?? '', w.rev);
    expect(res.status).toBe(200);
    const out = (await res.json()) as { undo: boolean };
    expect(out.undo).toBe(false);
    expect(await recipeRows()).toEqual(before);
  });
});

describe('AC9 adoption on approval', () => {
  it('copies each distinct ref in one write, rewrites the doc, keeps why and person rows', async () => {
    await seedRecipes();
    const { week: w, doc, refs } = await withRefs();
    const persons = await personRows();
    const before = await recipeRows();
    const res = await approve(b(), w.rev);
    expect(res.status).toBe(200);
    const out = await body(res);
    expect(out.adopted).toBe(refs.length);
    const after = await recipeRows();
    const added = after.filter((r) => !before.some((x) => x.id === r.id));
    expect(added.map((r) => r.bank_id).sort()).toEqual(refs.map((r) => bankIdOf(r)).sort());
    for (const r of added) {
      const p = SYNTHETIC_BANK.get(r.bank_id ?? '');
      expect(r).toMatchObject({
        household_id: hh.ids.h1,
        origin: 'bank',
        rev: 1,
        name_key: p?.nameKey,
        archived_at: null,
      });
      expect(r.content).toEqual(p?.content);
    }
    expect(after.filter((r) => before.some((x) => x.id === r.id))).toEqual(before);
    const stored = await storedDoc();
    expect(refsOf(stored)).toEqual([]);
    const ids = new Map(added.map((r) => [`bank:${r.bank_id ?? ''}`, r.id]));
    stored.meals.forEach((m, i) => {
      const was = doc.meals[i];
      expect({ ...m, recipeId: null }).toEqual({ ...was, recipeId: null });
      const old = was?.recipeId ?? null;
      expect(m.recipeId).toBe(old !== null && ids.has(old) ? ids.get(old) : old);
    });
    const rest = (d: WeekDoc) => ({ ...d, meals: [], approvedBy: [], approvedAt: null });
    expect(rest(stored)).toEqual(rest(doc));
    expect(stored.approvedBy).toEqual([hh.ids.personB]);
    expect(await personRows()).toEqual(persons);
    // The response and A's GET name the adopted dishes as household recipes.
    for (const id of ids.values()) {
      expect(out.week?.recipes[id]).not.toHaveProperty('bankId');
      expect(out.week?.recipes[id]?.name).toBeDefined();
    }
    const aWeek = await week(await get(a()));
    expect(Object.keys(aWeek.recipes).some((k) => k.startsWith('bank:'))).toBe(false);
    expect(parseWeekBody(out)).not.toBeNull();
  });

  it('approved: false never adopts and never removes a copy; re-approving is a no-op', async () => {
    await seedRecipes();
    const { week: w } = await withRefs();
    const before = await recipeRows();
    const no = await approve(a(), w.rev, false);
    expect(no.status).toBe(200);
    expect(await body(no)).not.toHaveProperty('adopted');
    expect(await recipeRows()).toEqual(before);
    const yes = await approve(a(), w.rev + 1);
    expect((await body(yes)).adopted).toBeGreaterThan(0);
    const adopted = await recipeRows();
    const unapprove = await approve(a(), w.rev + 2, false);
    expect(unapprove.status).toBe(200);
    const again = await approve(b(), w.rev + 3);
    expect(again.status).toBe(200);
    expect(await body(again)).not.toHaveProperty('adopted');
    expect(await recipeRows()).toEqual(adopted);
  });

  it('reuses an unarchived copy added from "Ideias" meanwhile', async () => {
    await seedRecipes();
    const { week: w, refs } = await withRefs();
    const id = bankIdOf(refs[0] ?? '') ?? '';
    const sdbA = scopedDb(t.db, await scopeForPerson(t.db, hh.ids.personA));
    const copy = await insertRecipe(sdbA, prepared(recipe('Ideia copiada')), 'bank', id);
    if (!copy.ok) throw new Error('copy failed');
    const res = await approve(a(), w.rev);
    expect((await body(res)).adopted).toBe(refs.length);
    const rows = (await recipeRows()).filter((r) => r.bank_id === id && r.archived_at === null);
    expect(rows.map((r) => r.id)).toEqual([copy.value.id]);
    expect((await storedDoc()).meals.some((m) => m.recipeId === copy.value.id)).toBe(true);
  });
});

describe('AC10 idempotent and race-safe', () => {
  it('two members approving at the same rev: one 200, one WEEK_STALE, one copy per bank id', async () => {
    await seedRecipes();
    const { week: w, refs } = await withRefs();
    const res = await Promise.all([approve(a(), w.rev), approve(b(), w.rev)]);
    expect(res.map((r) => r.status).sort()).toEqual([200, 409]);
    const loser = res.find((r) => r.status === 409);
    expect(await loser?.json()).toEqual({ code: 'WEEK_STALE' });
    const copies = (await recipeRows()).filter((r) => r.bank_id !== null && !r.archived_at);
    expect(copies.map((r) => r.bank_id).sort()).toEqual(refs.map((r) => bankIdOf(r)).sort());
    // The retry finds no ref and inserts nothing.
    const retry = await approve(b(), w.rev + 1);
    expect(retry.status).toBe(200);
    expect(await body(retry)).not.toHaveProperty('adopted');
    expect((await recipeRows()).filter((r) => r.bank_id !== null && !r.archived_at)).toEqual(
      copies,
    );
  });

  it('two weeks sharing a ref, approved in parallel, end with one copy', async () => {
    bank = new Map([...SYNTHETIC_BANK].filter(([k]) => k === 'ideia-um'));
    await seedRecipes();
    const one = await withRefs(THIS);
    const two = await withRefs(NEXT);
    expect(one.refs).toEqual(['bank:ideia-um']);
    expect(two.refs).toEqual(['bank:ideia-um']);
    const res = await Promise.all([
      approve(a(), one.week.rev, true, THIS),
      approve(b(), two.week.rev, true, NEXT),
    ]);
    expect(res.map((r) => r.status)).toEqual([200, 200]);
    const copies = (await recipeRows()).filter((r) => r.bank_id === 'ideia-um' && !r.archived_at);
    expect(copies).toHaveLength(1);
    for (const start of [THIS, NEXT])
      expect((await storedDoc(start)).meals.some((m) => m.recipeId === copies[0]?.id)).toBe(true);
  });

  it('a parallel "Adicionar às receitas da casa" of the same idea ends with one copy', async () => {
    bank = preparedBank();
    await seedRecipes();
    let found: { rev: number } | null = null;
    for (seed = 1; seed < 40 && !found; seed += 1)
      found = await withRefsOrSkip((await storedDocRev()) ?? null);
    if (!found) throw new Error('no seed proposes a committed idea');
    const w = found;
    const refs = [...new Set(refsOf(await storedDoc()).flatMap((m) => m.recipeId ?? []))];
    const id = bankIdOf(refs[0] ?? '') ?? '';
    const [approved, added] = await Promise.all([
      approve(a(), w.rev),
      api(b().app, 'POST', '/api/recipes', { cookie: b().cookie, body: { fromBank: id } }),
    ]);
    expect([200, 409]).toContain(approved.status);
    expect([201, 409]).toContain(added.status);
    for (const ref of refs) {
      const live = (await recipeRows()).filter(
        (r) => r.bank_id === bankIdOf(ref) && r.archived_at === null,
      );
      expect(live.length).toBeLessThanOrEqual(1);
    }
    expect(
      (await recipeRows()).filter((r) => r.bank_id === id && r.archived_at === null),
    ).toHaveLength(1);
  });
});

/** A's `ScopedDb` for service-level calls, with `wrap` applied to every transaction's `shared`. */
async function serviceDb(
  wrap: (shared: ScopedDb['shared']) => ScopedDb['shared'] = (s) => s,
  before: () => Promise<void> = () => Promise.resolve(),
): Promise<ScopedDb> {
  const real = scopedDb(t.db, await scopeForPerson(t.db, hh.ids.personA));
  const noPlanning = <D extends ScopedDb>(db: D, over: Partial<ScopedDb>): D =>
    Object.defineProperty({ ...db, ...over }, 'weekPlanning', {
      get(): never {
        throw new Error('approve must not plan');
      },
    });
  return noPlanning(real, {
    transaction: async <T>(fn: (tx: ScopedDb) => Promise<T>): Promise<T> => {
      await before();
      return real.transaction((tx) => fn(noPlanning(tx, { shared: wrap(tx.shared) })));
    },
  });
}

const deps = (): WeekDeps => ({
  today: () => TODAY,
  newSeed: () => seed,
  reference: foodReference,
  bank: () => bank,
});

const uniqueViolation = () => Object.assign(new Error('duplicate'), { code: '23505' });

describe('AC10 transaction: CAS rollback and unique-violation retry (service level)', () => {
  it('a CAS miss rolls the inserts back: WEEK_STALE, recipe unchanged', async () => {
    await seedRecipes();
    const { week: w } = await withRefs();
    const before = await recipeRows();
    const sdb = await serviceDb(undefined, async () => {
      await t.query(`update week_plan set rev = rev + 1 where start = '${THIS}'`);
    });
    expect(await approveWeek(sdb, THIS, w.rev, true, deps())).toEqual({
      ok: false,
      code: 'WEEK_STALE',
    });
    expect(await recipeRows()).toEqual(before);
  });

  it('a unique violation retries the whole step once, then answers WEEK_STALE', async () => {
    await seedRecipes();
    const { week: w, refs } = await withRefs();
    const before = await recipeRows();
    let fails = 1;
    const flaky = (shared: ScopedDb['shared']): ScopedDb['shared'] => ({
      ...shared,
      insert: ((...args: Parameters<ScopedDb['shared']['insert']>) => {
        if (fails > 0) {
          fails -= 1;
          return Promise.reject(uniqueViolation());
        }
        return shared.insert(...args);
      }) as ScopedDb['shared']['insert'],
    });
    const ok = await approveWeek(await serviceDb(flaky), THIS, w.rev, true, deps());
    expect(ok).toMatchObject({ ok: true, adopted: refs.length });
    expect((await recipeRows()).length).toBe(before.length + refs.length);

    // Always violating: one retry, then WEEK_STALE with nothing written.
    await t.query(`delete from recipe where bank_id is not null and archived_at is null`);
    // Own recipe ids are random uuids, so the planner input (and whether a given seed proposes an
    // idea) differs between runs; ideas are capped at 2, never guaranteed. Take the first seed
    // that proposes one, as the parallel "Adicionar" test does.
    let again: { rev: number } | null = null;
    for (seed = 1; seed < 40 && !again; seed += 1)
      again = await withRefsOrSkip((await storedDocRev()) ?? null);
    if (!again) throw new Error('no seed proposes an idea');
    const mid = await recipeRows();
    fails = Number.POSITIVE_INFINITY;
    const stale = await approveWeek(await serviceDb(flaky), THIS, again.rev, true, deps());
    expect(stale).toEqual({ ok: false, code: 'WEEK_STALE' });
    expect(await recipeRows()).toEqual(mid);
  });

  it('approve never reads planning data (weekPlanning stub throws) and logs counts only', async () => {
    await seedRecipes();
    const { week: w, refs } = await withRefs();
    const lines: string[] = [];
    for (const k of ['log', 'info', 'warn', 'error', 'debug'] as const)
      vi.spyOn(console, k).mockImplementation((...args: unknown[]) => {
        lines.push(args.map(String).join(' '));
      });
    const r = await approveWeek(await serviceDb(), THIS, w.rev, true, deps());
    expect(r).toMatchObject({ ok: true, adopted: refs.length });
    expect(lines).toEqual([`week_bank_adopted:${String(refs.length)}`]);
  });
});

/** Regenerates this week at `rev`; the stored doc's refs, or null when this seed proposes none. */
async function withRefsOrSkip(rev: number | null): Promise<{ rev: number } | null> {
  const res = await generate(a(), rev);
  expect(res.status).toBe(201);
  const w = await week(res);
  return refsOf(await storedDoc()).length > 0 ? { rev: w.rev } : null;
}

describe('AC11 not adoptable: the approval still succeeds and the ref stays', () => {
  it('a name taken by an own recipe after generation', async () => {
    await seedRecipes();
    const { week: w, refs } = await withRefs();
    const [ref] = refs;
    const name = SYNTHETIC_BANK.get(bankIdOf(ref ?? '') ?? '')?.content.name ?? '';
    await addOwn(name);
    const res = await approve(a(), w.rev);
    expect(res.status).toBe(200);
    const out = await body(res);
    expect(out.adopted ?? 0).toBe(refs.length - 1);
    expect(refsOf(await storedDoc()).map((m) => m.recipeId)).toContain(ref);
    expect(out.week?.recipes[ref ?? '']).toMatchObject({ name, bankId: bankIdOf(ref ?? '') });
  });

  it('the household at RECIPE_LIMIT', async () => {
    await seedRecipes();
    const { week: w, refs } = await withRefs();
    const [{ n } = { n: 0 }] = await t.query<{ n: number }>(
      `select count(*)::int as n from recipe where household_id = '${hh.ids.h1}' and archived_at is null`,
    );
    await t.query(
      `insert into recipe (household_id, content, name_key)
       select '${hh.ids.h1}', '{}'::jsonb, 'enchimento ' || g
       from generate_series(1, ${String(RECIPE_LIMIT - n)}) g`,
    );
    const before = await recipeRows();
    const res = await approve(a(), w.rev);
    expect(res.status).toBe(200);
    expect(await body(res)).not.toHaveProperty('adopted');
    expect(await recipeRows()).toEqual(before);
    expect(
      refsOf(await storedDoc())
        .map((m) => m.recipeId)
        .sort(),
    ).toEqual(expect.arrayContaining(refs));
  });

  it('the bank entry no longer exists', async () => {
    await seedRecipes();
    const { week: w, refs } = await withRefs();
    bank = new Map();
    const before = await recipeRows();
    const res = await approve(a(), w.rev);
    expect(res.status).toBe(200);
    expect(await body(res)).not.toHaveProperty('adopted');
    expect(await recipeRows()).toEqual(before);
    expect(new Set(refsOf(await storedDoc()).map((m) => m.recipeId))).toEqual(new Set(refs));
  });
});

describe('AC12 recency', () => {
  it("last week's idea is recent as its copy when adopted, else as the ref itself", async () => {
    await seedRecipes();
    // "Last week" is THIS for a NEXT generation.
    const { week: w, refs } = await withRefs(THIS);
    spy.inputs = [];
    await generated(a(), NEXT);
    const unadopted = (spy.inputs.at(-1) as PlannerInput).recent.map((r) => r.recipeId);
    for (const ref of refs) expect(unadopted).toContain(ref);

    expect((await approve(a(), w.rev)).status).toBe(200);
    const ids = (await recipeRows()).flatMap((r) =>
      r.bank_id !== null && r.archived_at === null ? [r.id] : [],
    );
    spy.inputs = [];
    const next = await week(await get(a(), NEXT));
    expect((await generate(a(), next.rev, NEXT)).status).toBe(201);
    const adopted = (spy.inputs.at(-1) as PlannerInput).recent.map((r) => r.recipeId);
    expect(adopted.some((id) => id.startsWith('bank:'))).toBe(false);
    for (const id of ids) expect(adopted).toContain(id);
  });
});

describe('Privacy: household data only', () => {
  /**
   * One run on the same DB with A's plan marked `mark`: B's generate and options bytes, and B's
   * approve and GET bodies with adopted copy ids named by their bank id. Cleans up after itself.
   */
  async function run(mark: string, at: string): Promise<{ bytes: string[]; bodies: unknown[] }> {
    const sdbA = scopedDb(t.db, await scopeForPerson(t.db, hh.ids.personA));
    await seedActivePlan(sdbA, markStrings(SYNTHETIC_PLAN, mark, false), at);
    const before = new Set((await recipeRows()).map((r) => r.id));
    // As in `withRefs`: the first seed whose week holds an idea (the same one in both twin runs).
    let text = '';
    let cell: WeekDoc['meals'][number] | undefined;
    for (const s of [SEED, 3, 4, 5, 6, 7, 8, 9]) {
      seed = s;
      const gen = await generate(b(), (await storedRev(THIS)) ?? null);
      expect(gen.status).toBe(201);
      text = await gen.text();
      cell = refsOf(await storedDoc())[0];
      if (cell) break;
    }
    if (!cell) throw new Error('no ref');
    const rev = (JSON.parse(text) as Body).week?.rev ?? 0;
    const bytes = [text, await (await optionsOf(b(), cell.key)).text()];
    const texts = [await (await approve(b(), rev)).text(), await (await get(b())).text()];
    const copies = (await recipeRows()).filter((r) => !before.has(r.id));
    const named = texts.map((x) =>
      copies.reduce((acc, r) => acc.replaceAll(r.id, `copy:${r.bank_id ?? ''}`), x),
    );
    for (const r of copies) expect(JSON.stringify(r)).not.toContain(mark);
    await t.query(`delete from week_plan_person`);
    await t.query(`delete from week_plan`);
    for (const r of copies) await t.query(`delete from recipe where id = '${r.id}'`);
    return { bytes, bodies: named.map((x) => JSON.parse(x) as unknown) };
  }

  it("B's bytes are identical across twin runs that differ only in A's private strings", async () => {
    await seedRecipes();
    const one = await run(MARK, '2026-02-01');
    const two = await run('¤', '2026-02-02');
    expect(two.bytes).toEqual(one.bytes);
    expect(two.bodies).toEqual(one.bodies);
    const all = [...one.bytes, ...one.bodies.map((x) => JSON.stringify(x))];
    for (const x of all) expect(x).not.toContain(MARK);
    expect(one.bodies[0]).toHaveProperty('adopted');
  });

  it('adoption touches only H1 recipe and week_plan rows; C sees nothing', async () => {
    await seedRecipes();
    await seedRecipes(c());
    const { week: w } = await withRefs();
    const cGen = await generate(c(), null);
    expect(cGen.status).toBe(201);
    const snapshot = async () => ({
      h2: await t.query(`select * from recipe where household_id = '${hh.ids.h2}' order by id`),
      h2weeks: await t.query(
        `select * from week_plan where household_id = '${hh.ids.h2}' order by id`,
      ),
      persons: await personRows(),
      context: await t.query(`select * from household_context order by household_id`),
    });
    const before = await snapshot();
    const cText = await (await get(c())).text();
    expect((await approve(a(), w.rev)).status).toBe(200);
    expect(await snapshot()).toEqual(before);
    expect(await (await get(c())).text()).toBe(cText);
    // Copy rows carry no person id.
    const columns = await t.query<{ column_name: string }>(
      `select column_name from information_schema.columns where table_name = 'recipe'`,
    );
    expect(columns.map((x) => x.column_name)).not.toContain('person_id');
  });

  it('options and the view after approval parse with the 033c client parser', async () => {
    await seedRecipes();
    const { week: w } = await withRefs();
    const res = await approve(a(), w.rev);
    const parsed = parseWeekBody(await res.json());
    expect(parsed?.status).toBeDefined();
    expect(TODAY).toBe('2026-03-04');
  });
});

describe('Per-week cap (027e re-review): fresh copies count against the 2 new ideas', () => {
  const TEN: ReadonlyMap<string, PreparedRecipe> = new Map(
    Array.from({ length: 10 }, (_, i) => [
      `nova-${String(i)}`,
      prepared(recipe(`Nova ideia ${String(i)}`)),
    ]),
  );

  it('one dish and a 10-entry bank: generate/approve, then regenerate/approve 3 times, adds at most 2', async () => {
    bank = TEN;
    await addOwn('Arroz um');
    const before = await recipeRows();
    const copyIds = async () =>
      new Set(
        (await recipeRows())
          .filter((r) => r.bank_id !== null && !before.some((x) => x.id === r.id))
          .map((r) => r.id),
      );
    /** Distinct refs plus distinct fresh copies a stored doc holds. */
    const newIn = async (doc: Pick<WeekDoc, 'meals'>) => {
      const copies = await copyIds();
      return new Set(
        doc.meals.flatMap((m) =>
          m.recipeId !== null && (bankIdOf(m.recipeId) !== null || copies.has(m.recipeId))
            ? [m.recipeId]
            : [],
        ),
      );
    };
    let rev = (await generated()).rev;
    expect(refsOf(await storedDoc()).length).toBeGreaterThan(0);
    for (let cycle = 0; cycle < 4; cycle += 1) {
      if (cycle > 0) {
        const res = await generate(a(), rev);
        expect(res.status).toBe(201);
        rev = (await week(res)).rev;
      }
      const proposed = await storedDoc();
      expect((await newIn(proposed)).size).toBeLessThanOrEqual(2);
      for (const m of proposed.meals)
        if (m.recipeId !== null && (await newIn({ meals: [m] })).size > 0)
          expect(m.kind).toBe('shared');
      const res = await approve(a(), rev);
      expect(res.status).toBe(200);
      rev = (await week(res)).rev;
      expect((await newIn(await storedDoc())).size).toBeLessThanOrEqual(2);
      expect((await copyIds()).size).toBeLessThanOrEqual(2);
    }
    expect((await recipeRows()).length - before.length).toBeLessThanOrEqual(2);
    expect((await copyIds()).size).toBeGreaterThan(0);
    // Fresh copies are offered to the planner as new (known: false), never as known dishes.
    const input = spy.inputs.at(-1) as PlannerInput;
    const copies = await copyIds();
    for (const r of input.recipes) if (copies.has(r.id)) expect(r.known).toBe(false);
  });
});

describe('Non-shared cells (027e re-review): ideas stay on shared cells; hidden cells stay hidden', () => {
  /** A out Mon–Wed of NEXT, B lunch box Thu–Fri, B shares no meal names. */
  async function routine(): Promise<void> {
    const op = async (who: Who, memberId: string, from: string, to: string, value: string) => {
      const meals = value === 'out' ? ['lunch', 'dinner'] : ['lunch'];
      const res = await api(who.app, 'POST', '/api/household/context/ops', {
        cookie: who.cookie,
        body: { ops: [{ op: 'setAttendance', memberId, from, to, meals, value }] },
      });
      expect(res.status).toBe(200);
    };
    await op(a(), hh.ids.personA, NEXT, '2026-03-11', 'out');
    await op(b(), hh.ids.personB, '2026-03-12', '2026-03-13', 'lunchbox');
    const off = await api(b().app, 'PATCH', '/api/me/sharing', {
      cookie: b().cookie,
      body: { personalMeals: false },
    });
    expect(off.status).toBe(200);
  }

  const hidden = (m: WeekDoc['meals'][number]) =>
    m.kind !== 'shared' && m.eaters.length === 1 && m.eaters[0] === hh.ids.personB;

  /**
   * Two own dishes for the six shared cells (Thu–Sun): shared cells are placed first (028e2), so
   * only a shortage of known dishes there (repeat gap) leaves room for an idea.
   */
  const seedFew = () => seedRecipes(a(), 2);

  /** First seed whose NEXT proposal holds a ref (generated by A). */
  async function proposalWithRefs(): Promise<{ text: string; rev: number; doc: WeekDoc }> {
    for (seed = 1; seed < 40; seed += 1) {
      const res = await generate(a(), (await storedRev(NEXT)) ?? null, NEXT);
      expect(res.status).toBe(201);
      const text = await res.text();
      const doc = await storedDoc(NEXT);
      if (refsOf(doc).length > 0)
        return { text, rev: (JSON.parse(text) as Body).week?.rev ?? 0, doc };
    }
    throw new Error('no seed proposes an idea');
  }

  it('refs only on shared cells, never in person docs; A sees no hidden dish; approval adopts shared refs only', async () => {
    await seedFew();
    await routine();
    const { rev, doc } = await proposalWithRefs();
    expect(doc.meals.some((m) => m.kind !== 'shared')).toBe(true);
    expect(doc.meals.some(hidden)).toBe(true);
    for (const m of refsOf(doc)) expect(m.kind).toBe('shared');
    for (const p of await personRows()) expect(JSON.stringify(p)).not.toContain('bank:');

    const aWeek = await week(await get(a(), NEXT));
    const hiddenIds = new Set(doc.meals.filter(hidden).flatMap((m) => m.recipeId ?? []));
    const shown = new Set(
      [...aWeek.meals, ...aWeek.mine.meals].flatMap((m) => (m.recipeId ? [m.recipeId] : [])),
    );
    for (const m of aWeek.meals.filter((x) => doc.meals.some((d) => d.key === x.key && hidden(d))))
      expect(m).not.toHaveProperty('recipeId');
    expect(Object.keys(aWeek.recipes).sort()).toEqual([...shown].sort());
    const ownNames = new Map(
      (await recipeRows()).map((r) => [r.id, (r.content as { name?: string }).name]),
    );
    for (const id of hiddenIds)
      if (!shown.has(id))
        expect(Object.values(aWeek.recipes).map((r) => r.name)).not.toContain(ownNames.get(id));

    const before = await recipeRows();
    const sharedRefs = [
      ...new Set(refsOf(doc).flatMap((m) => (m.kind === 'shared' ? [m.recipeId ?? ''] : []))),
    ].sort();
    const res = await approve(a(), rev, true, NEXT);
    expect(res.status).toBe(200);
    expect((await body(res)).adopted).toBe(sharedRefs.length);
    const added = (await recipeRows()).filter((r) => !before.some((x) => x.id === r.id));
    expect(added.map((r) => `bank:${r.bank_id ?? ''}`).sort()).toEqual(sharedRefs);
    const after = await storedDoc(NEXT);
    doc.meals.forEach((m, i) => {
      if (m.kind !== 'shared') expect(after.meals[i]?.recipeId).toBe(m.recipeId);
    });
  });

  it("A's generate, GET and approve bytes are identical across twins differing only in B's solo dishes", async () => {
    await seedFew();
    await routine();
    async function run(twist: boolean): Promise<string[]> {
      const before = new Set((await recipeRows()).map((r) => r.id));
      const { text: gen, rev, doc } = await proposalWithRefs();
      if (twist) {
        // B's solo cells get another dish: a recipe A's view never names.
        const solo = await addOwn('Prato só do B', b());
        const meals = doc.meals.map((m) => (hidden(m) ? { ...m, recipeId: solo } : m));
        await t.query(
          `update week_plan set doc = '${JSON.stringify({ ...doc, meals }).replaceAll("'", "''")}'::jsonb
           where household_id = '${hh.ids.h1}' and start = '${NEXT}'`,
        );
      }
      const got = await (await get(a(), NEXT)).text();
      const appr = await (await approve(a(), rev, true, NEXT)).text();
      const copies = (await recipeRows()).filter((r) => !before.has(r.id) && r.bank_id !== null);
      const named = [gen, got, appr].map((x) =>
        copies.reduce((acc, r) => acc.replaceAll(r.id, `copy:${r.bank_id ?? ''}`), x),
      );
      await t.query(`delete from week_plan_person`);
      await t.query(`delete from week_plan`);
      for (const r of (await recipeRows()).filter((x) => !before.has(x.id)))
        await t.query(`delete from recipe where id = '${r.id}'`);
      return named;
    }
    const one = await run(false);
    const two = await run(true);
    // generate and GET byte for byte; approve modulo key order (copy ids are fresh UUIDs, so
    // `recipes` sorts differently once they are renamed).
    expect(two.slice(0, 2)).toEqual(one.slice(0, 2));
    expect(JSON.parse(two[2] ?? '') as unknown).toEqual(JSON.parse(one[2] ?? '') as unknown);
    expect(JSON.parse(one[2] ?? '{}')).toHaveProperty('adopted');
  });
});

/** The stored rev of the week at `start`, or undefined. */
async function storedRev(start: string): Promise<number | undefined> {
  const [row] = await t.query<{ rev: number }>(
    `select rev from week_plan where household_id = '${hh.ids.h1}' and start = '${start}'`,
  );
  return row?.rev;
}

describe('Post-commit view failure (027e re-review)', () => {
  it('a stored approval whose view cannot be rebuilt answers the pre-built week and adopted', async () => {
    await seedRecipes();
    const { week: w, refs } = await withRefs();
    const base = await serviceDb();
    let committed = false;
    const transaction = async <T>(fn: (tx: ScopedDb) => Promise<T>): Promise<T> => {
      const r = await base.transaction(fn);
      committed = true;
      return r;
    };
    // A proxy, not a spread: `base.weekPlanning` is a throwing getter.
    const sdb = new Proxy(base, {
      get(target, prop, receiver) {
        if (prop === 'transaction') return transaction;
        if (prop === 'own' && committed) throw new Error('view down');
        return Reflect.get(target, prop, receiver) as unknown;
      },
    });
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const r = await approveWeek(sdb, THIS, w.rev, true, deps());
    expect(r).toMatchObject({ ok: true, adopted: refs.length });
    if (!r.ok) throw new Error('not ok');
    // The pre-built view still names the refs; the stored doc holds the copies.
    for (const ref of refs) expect(r.week?.recipes).toHaveProperty([ref]);
    expect(r.week?.rev).toBe(w.rev + 1);
    expect(refsOf(await storedDoc())).toEqual([]);
    expect(errors.mock.calls.map((c) => c.map(String).join(' '))).toEqual([
      'week_adopted_view_failed',
    ]);
  });
});

describe('028d follow-up: fresh bank copies never pass 2, at any level and across weeks', () => {
  const setNovelty = async (level: string) => {
    const res = await api(a().app, 'POST', '/api/household/context/ops', {
      cookie: a().cookie,
      body: { ops: [{ op: 'setNovelty', level }] },
    });
    expect(res.status).toBe(200);
  };
  const ideas = (prefix: string): [string, PreparedRecipe][] =>
    Array.from({ length: 6 }, (_, i) => [
      `${prefix}-${String(i)}`,
      prepared(recipe(`${prefix} ideia ${String(i)}`)),
    ]);
  const freshCopies = async () =>
    (await recipeRows()).filter((r) => r.bank_id !== null && r.archived_at === null);
  const distinctRefs = async (start: string) => [
    ...new Set(refsOf(await storedDoc(start)).flatMap((m) => m.recipeId ?? [])),
  ];

  /** The first seed whose proposal for `start` holds `n` distinct ideas; its rev and refs. */
  async function proposal(start: string, n: number): Promise<{ rev: number; refs: string[] }> {
    for (seed = 1; seed < 60; seed += 1) {
      const res = await generate(a(), (await storedRev(start)) ?? null, start);
      expect(res.status).toBe(201);
      const refs = await distinctRefs(start);
      if (refs.length === n) return { rev: (await week(res)).rev, refs };
    }
    throw new Error(`no seed proposes ${String(n)} ideas`);
  }

  it('`adventurous` approving 3 ideas adopts 2; the third stays a bank ref', async () => {
    bank = new Map(ideas('nova'));
    await addOwn('Arroz um');
    await setNovelty('adventurous');
    const { rev, refs } = await proposal(THIS, 3);
    expect((spy.inputs.at(-1) as PlannerInput).novelty).toEqual({ maxNew: 3, strict: true });
    const res = await approve(a(), rev);
    expect(res.status).toBe(200);
    expect((await body(res)).adopted).toBe(2);
    expect(await freshCopies()).toHaveLength(2);
    const left = await distinctRefs(THIS);
    expect(left).toHaveLength(1);
    expect(refs).toContain(left[0]);
    // With the cap spent, the next proposal is offered no bank candidate.
    spy.inputs = [];
    expect((await generate(a(), rev + 1)).status).toBe(201);
    const input = spy.inputs.at(-1) as PlannerInput;
    expect(input.recipes.some((r) => r.id.startsWith('bank:'))).toBe(false);
  });

  it('this week and next proposed before either approval: the second approval adopts none', async () => {
    const one = ideas('esta');
    const two = ideas('outra');
    bank = new Map(one);
    await addOwn('Arroz um');
    const first = await proposal(THIS, 2);
    bank = new Map(two);
    const second = await proposal(NEXT, 2);
    bank = new Map([...one, ...two]);
    const a1 = await approve(a(), first.rev, true, THIS);
    expect(a1.status).toBe(200);
    expect((await body(a1)).adopted).toBe(2);
    const a2 = await approve(a(), second.rev, true, NEXT);
    expect(a2.status).toBe(200);
    expect((await body(a2)).adopted ?? 0).toBe(0);
    expect(await freshCopies()).toHaveLength(2);
    expect(await distinctRefs(NEXT)).toEqual(expect.arrayContaining(second.refs));
  });

  it('a copy made through "Adicionar" meanwhile leaves room for one adoption across both weeks', async () => {
    const one = ideas('esta');
    const two = ideas('outra');
    bank = new Map(one);
    await addOwn('Arroz um');
    const first = await proposal(THIS, 2);
    bank = new Map(two);
    const second = await proposal(NEXT, 2);
    bank = new Map([...one, ...two]);
    const [real] = [...preparedBank().keys()];
    if (!real) throw new Error('empty bank');
    const added = await api(b().app, 'POST', '/api/recipes', {
      cookie: b().cookie,
      body: { fromBank: real },
    });
    expect(added.status).toBe(201);
    expect(await freshCopies()).toHaveLength(1);
    const a1 = await approve(a(), first.rev, true, THIS);
    expect((await body(a1)).adopted).toBe(1);
    const a2 = await approve(a(), second.rev, true, NEXT);
    expect(a2.status).toBe(200);
    expect((await body(a2)).adopted ?? 0).toBe(0);
    expect(await freshCopies()).toHaveLength(2);
  });
});
