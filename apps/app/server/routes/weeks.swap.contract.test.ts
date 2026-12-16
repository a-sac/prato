/**
 * Spec 033d contract (AC9 with AC6/AC7): `GET /api/weeks/:start/meals/:key/options` and
 * `PATCH /api/weeks/:start/meals/:key` on pglite with synthetic H1 (A owner, B partner) and H2 (C).
 * Only server-computed options are accepted; the other member's single-eater cells and personal
 * meals are the same 404 as an unknown key; own personal swaps write only the caller's row.
 */
import { loadPersonWeekDoc, loadWeekDoc, type PersonWeekDoc, type WeekDoc } from '@prato/domain';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseOptionsBody, parseWeekBody } from '../../src/week/api.ts';
import { SYNTHETIC_PLAN } from '../../../../packages/domain/test/arbitraries/plan-rules.ts';
import { scopedDb } from '../db/scoped.ts';
import { seedActivePlan } from '../db/test/plan-rules.ts';
import { createTestDb, type TestDb } from '../db/test/pglite.ts';
import { scopeForPerson } from '../db/test/scope.ts';
import { api, seedLinkedHouseholds, type Household } from '../http/test/api.ts';

/**
 * The swap write recomputes the options and re-gates in one request, so `OTHERS_CELL` is only
 * reachable when the other member's private data changes between the two. `race.on` replays that
 * race in the domain: the listing step runs as if the other member had no plan yet, then the real
 * gate judges the swapped week with their plan. Off, `applySwap` is the real one. The replay
 * proves only the route's 409 mapping and its opaque body; the gate's judgment itself is covered by
 * the domain tests (`swap.test.ts`).
 */
const race = vi.hoisted(() => ({ on: false }));
vi.mock('@prato/domain', async (importOriginal) => {
  const d = await importOriginal<typeof import('@prato/domain')>();
  return {
    ...d,
    applySwap: (...args: Parameters<typeof d.applySwap>): ReturnType<typeof d.applySwap> => {
      if (!race.on) return d.applySwap(...args);
      const [input, doc, persons, memberIds, key, viewer, recipeId, prefs, offered] = args;
      const listedBefore = {
        ...input,
        eaters: input.eaters.map((e) => (e.memberId === viewer ? e : { ...e, rules: null })),
      };
      const r = d.applySwap(
        listedBefore,
        doc,
        persons,
        memberIds,
        key,
        viewer,
        recipeId,
        prefs,
        offered,
      );
      if (!r.ok) return r;
      const after = d.checkAll(...d.forCheck(r.household, { ...persons, ...r.persons }), input);
      const gate = d.swapGate(after, viewer);
      if (gate === 'ok') return r;
      return { ok: false, error: gate === 'othersCell' ? 'othersCell' : 'notAnOption' };
    },
  };
});

// Wednesday 2026-03-04 in Lisbon: this week starts Monday 03-02.
const NOW = new Date('2026-03-04T10:00:00Z');
const TODAY = '2026-03-04';
const THIS = '2026-03-02';

let t: TestDb;
let hh: Household;

beforeEach(async () => {
  t = await createTestDb();
  hh = await seedLinkedHouseholds(t.db, { app: { clock: () => NOW, newSeed: () => 12345 } });
});
afterEach(async () => {
  race.on = false;
  await t.close();
});

interface Who {
  app: Household['h']['app'];
  cookie: string;
}
const a = (): Who => ({ app: hh.h.app, cookie: hh.cookies.a });
const b = (): Who => ({ app: hh.h.app, cookie: hh.cookies.b });
const c = (): Who => ({ app: hh.hc.app, cookie: hh.cookies.c });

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

async function seedRecipes(): Promise<string[]> {
  const ids: string[] = [];
  const add = async (content: unknown) => {
    const res = await api(a().app, 'POST', '/api/recipes', {
      cookie: a().cookie,
      body: { content },
    });
    expect(res.status).toBe(201);
    ids.push(((await res.json()) as { id: string }).id);
  };
  for (const name of ['Arroz um', 'Arroz dois', 'Arroz três', 'Arroz quatro', 'Arroz cinco'])
    await add(recipe(name));
  for (const name of ['Torrada', 'Pão com queijo'])
    await add(
      recipe(name, {
        meals: ['lunch'],
        tags: ['breakfast', 'snack'],
        totalMinutes: 5,
        activeMinutes: 5,
      }),
    );
  return ids;
}

/** A takes a lunch box every weekday: B eats lunch alone (individual cell), A has a lunch box. */
async function lunchboxRoutine(): Promise<void> {
  const ops = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
    op: 'setPattern',
    memberId: hh.ids.personA,
    weekday,
    meal: 'lunch',
    value: 'lunchbox',
  }));
  const res = await api(a().app, 'POST', '/api/household/context/ops', {
    cookie: a().cookie,
    body: { ops },
  });
  expect(res.status).toBe(200);
}

interface View {
  rev: number;
  members: { id: string; isSelf: boolean; approved: boolean }[];
  meals: { key: string; date: string; kind: string; eaters: string[]; recipeId?: string | null }[];
  mine: { meals: { key: string; recipeId: string | null }[]; fits: Record<string, string> };
}
const view = async (res: Response): Promise<View> => {
  const w = ((await res.json()) as { week: View | null }).week;
  if (!w) throw new Error('no week');
  return w;
};

const get = (who: Who) => api(who.app, 'GET', `/api/weeks/${THIS}`, { cookie: who.cookie });
const generate = async (who: Who = a()) => {
  const res = await api(who.app, 'POST', `/api/weeks/${THIS}/generate`, {
    cookie: who.cookie,
    body: { rev: null },
  });
  expect(res.status).toBe(201);
  return view(res);
};
const approve = (who: Who, rev: number) =>
  api(who.app, 'POST', `/api/weeks/${THIS}/approve`, {
    cookie: who.cookie,
    body: { rev, approved: true },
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
async function optionIds(who: Who, key: string): Promise<string[]> {
  const res = await optionsOf(who, key);
  expect(res.status).toBe(200);
  return ((await res.json()) as { options: { id: string }[] }).options.map((o) => o.id);
}

interface Rows {
  plans: { household_id: string; doc: unknown; rev: number }[];
  persons: { person_id: string; doc: unknown; rev: number }[];
}
async function rows(): Promise<Rows> {
  return {
    plans: await t.query(`select household_id, doc, rev from week_plan order by id`),
    persons: await t.query(
      `select person_id, doc, rev from week_plan_person order by person_id, week_plan_id`,
    ),
  };
}
async function storedDoc(): Promise<WeekDoc> {
  const [row] = await t.query<{ doc: unknown }>(
    `select doc from week_plan where start = '${THIS}'`,
  );
  const loaded = loadWeekDoc(row?.doc, [hh.ids.personA, hh.ids.personB]);
  if (!loaded.ok) throw new Error('stored doc invalid');
  return loaded.value;
}
async function storedPerson(personId: string): Promise<PersonWeekDoc> {
  const [row] = await t.query<{ doc: unknown }>(
    `select doc from week_plan_person where person_id = '${personId}'`,
  );
  const loaded = loadPersonWeekDoc(row?.doc, personId, THIS);
  if (!loaded.ok) throw new Error('stored person doc invalid');
  return loaded.value;
}

const dinnerKey = `${TODAY}:dinner:shared:all`;

describe('AC9 options', () => {
  it('lists at most 8 ranked { id, name, totalMinutes }, never the current dish, no-store', async () => {
    await seedRecipes();
    const w = await generate();
    const current = w.meals.find((m) => m.key === dinnerKey)?.recipeId;
    const res = await optionsOf(a(), dinnerKey);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = (await res.json()) as { options: Record<string, unknown>[] };
    expect(Object.keys(body)).toEqual(['options']);
    expect(body.options.length).toBeGreaterThan(0);
    expect(body.options.length).toBeLessThanOrEqual(8);
    for (const o of body.options) {
      expect(Object.keys(o)).toEqual(['id', 'name', 'totalMinutes']);
      expect(o.id).not.toBe(current);
      expect(String(o.name)).toMatch(/^Arroz/);
    }
    expect(parseOptionsBody(body).map((o) => o.id)).toEqual(body.options.map((o) => o.id));
    // Same stored inputs, same list, for either member of a shared cell.
    expect(await optionIds(b(), dinnerKey)).toEqual(body.options.map((o) => o.id));
  });

  it('archived recipes are never offered', async () => {
    const ids = await seedRecipes();
    await generate();
    const before = await optionIds(a(), dinnerKey);
    const archived = before[0] ?? '';
    expect(ids).toContain(archived);
    const res = await api(a().app, 'DELETE', `/api/recipes/${archived}`, { cookie: a().cookie });
    expect([200, 204]).toContain(res.status);
    expect(await optionIds(a(), dinnerKey)).not.toContain(archived);
  });

  it('no week: 404 WEEK_NOT_FOUND; out of range: 400', async () => {
    await seedRecipes();
    const res = await optionsOf(a(), dinnerKey);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ code: 'WEEK_NOT_FOUND' });
    const out = await api(a().app, 'GET', `/api/weeks/2026-03-03/meals/x/options`, {
      cookie: a().cookie,
    });
    expect(out.status).toBe(400);
  });
});

describe('AC9 swap write and AC7 approvals', () => {
  it('an eligible dish outside the listed options: 409 NOT_AN_OPTION, byte-identical to an ineligible one', async () => {
    const ids = await seedRecipes();
    const w = await generate();
    const current = w.meals.find((m) => m.key === dinnerKey)?.recipeId;
    // Faster dishes added after the week was planned outrank the original ones.
    for (let i = 0; i < 10; i++) {
      const res = await api(a().app, 'POST', '/api/recipes', {
        cookie: a().cookie,
        body: {
          content: recipe(`Arroz rápido ${String(i)}`, { totalMinutes: 5, activeMinutes: 5 }),
        },
      });
      expect(res.status).toBe(201);
    }
    const listed = await optionIds(a(), dinnerKey);
    expect(listed).toHaveLength(8);
    const unlisted = ids.slice(0, 5).find((id) => id !== current && !listed.includes(id));
    expect(unlisted).toBeDefined();
    const before = await rows();
    const answer = async (res: Response) => ({
      status: res.status,
      type: res.headers.get('content-type'),
      cache: res.headers.get('cache-control'),
      text: await res.text(),
    });
    const refused = await answer(await patch(a(), dinnerKey, unlisted ?? '', w.rev));
    expect(refused.status).toBe(409);
    expect(JSON.parse(refused.text)).toEqual({ code: 'NOT_AN_OPTION' });
    // A lunch-only dish can never be a dinner.
    expect(await answer(await patch(a(), dinnerKey, ids[5] ?? '', w.rev))).toEqual(refused);
    expect(await rows()).toEqual(before);
  });

  it('a shared swap writes the option, bumps rev, clears the other approval, and undoes', async () => {
    await seedRecipes();
    const w = await generate();
    const previous = w.meals.find((m) => m.key === dinnerKey)?.recipeId ?? '';
    expect((await approve(b(), w.rev)).status).toBe(200);
    const [pick] = await optionIds(a(), dinnerKey);
    const res = await patch(a(), dinnerKey, pick ?? '', w.rev + 1);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const text = await res.text();
    expect(parseWeekBody(JSON.parse(text))).not.toBeNull();
    const after = JSON.parse(text) as { week: View; undo: boolean };
    expect(Object.keys(after)).toEqual(['week', 'undo']);
    // The answer says whether "Desfazer" will be accepted: no second options read (033d).
    expect(after.undo).toBe(true);
    expect(after.week.rev).toBe(w.rev + 2);
    expect(after.week.meals.find((m) => m.key === dinnerKey)?.recipeId).toBe(pick);
    expect(after.week.members.map((m) => m.approved)).toEqual([false, false]);
    const doc = await storedDoc();
    expect(doc.meals.find((m) => m.key === dinnerKey)?.recipeId).toBe(pick);
    expect(doc.servings.filter((s) => s.mealKey === dinnerKey).map((s) => s.memberId)).toEqual([
      hh.ids.personA,
      hh.ids.personB,
    ]);
    // B sees the swap on the next read; A undoes with the new rev.
    const bView = await view(await get(b()));
    expect(bView.meals.find((m) => m.key === dinnerKey)?.recipeId).toBe(pick);
    const undo = await patch(a(), dinnerKey, previous, after.week.rev);
    expect(undo.status).toBe(200);
    expect((await view(undo)).meals.find((m) => m.key === dinnerKey)?.recipeId).toBe(previous);
  });

  it('only a current option: 409 NOT_AN_OPTION; bad bodies 400; stale rev 409', async () => {
    const ids = await seedRecipes();
    const w = await generate();
    const current = w.meals.find((m) => m.key === dinnerKey)?.recipeId ?? '';
    const before = await rows();
    for (const id of [current, ids[5] ?? '', 'nao-existe']) {
      const res = await patch(a(), dinnerKey, id, w.rev);
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ code: 'NOT_AN_OPTION' });
    }
    for (const body of [{}, { recipeId: 'x' }, { recipeId: 1, rev: 1 }, { recipeId: '', rev: 1 }]) {
      const res = await api(a().app, 'PATCH', `/api/weeks/${THIS}/meals/${dinnerKey}`, {
        cookie: a().cookie,
        body,
      });
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ code: 'INVALID_BODY' });
    }
    const [pick] = await optionIds(a(), dinnerKey);
    const stale = await patch(a(), dinnerKey, pick ?? '', w.rev + 5);
    expect(stale.status).toBe(409);
    expect(await stale.json()).toEqual({ code: 'WEEK_STALE' });
    expect(await rows()).toEqual(before);
  });

  it('a racing approve and shared swap on the same rev: exactly one 409 WEEK_STALE', async () => {
    await seedRecipes();
    const w = await generate();
    const [pick] = await optionIds(a(), dinnerKey);
    const [x, y] = await Promise.all([
      approve(b(), w.rev),
      patch(a(), dinnerKey, pick ?? '', w.rev),
    ]);
    expect([x.status, y.status].sort()).toEqual([200, 409]);
  });
});

describe('AC9/AC6 edit rule and privacy', () => {
  it("B's options and swaps on A's lunch box or personal meal are byte-identical to an unknown key", async () => {
    await seedRecipes();
    await lunchboxRoutine();
    const w = await generate();
    const boxA = `${TODAY}:lunch:lunchbox:${hh.ids.personA}`;
    const aloneB = `${TODAY}:lunch:individual:${hh.ids.personB}`;
    expect(w.meals.map((m) => m.key)).toEqual(expect.arrayContaining([boxA, aloneB]));
    const breakfastA = (await storedPerson(hh.ids.personA)).meals.find(
      (m) => m.recipeId !== null,
    )?.key;
    expect(breakfastA).toBeDefined();
    const unknown = `${TODAY}:lunch:lunchbox:00000000-0000-4000-8000-000000000000`;
    const before = await rows();

    const answer = async (res: Response) => ({
      status: res.status,
      type: res.headers.get('content-type'),
      cache: res.headers.get('cache-control'),
      text: await res.text(),
    });
    const baseOptions = await answer(await optionsOf(b(), unknown));
    const basePatch = await answer(await patch(b(), unknown, 'qualquer', w.rev));
    expect(baseOptions.status).toBe(404);
    expect(JSON.parse(baseOptions.text)).toEqual({ code: 'MEAL_NOT_FOUND' });
    expect(basePatch).toEqual(baseOptions);
    for (const key of [boxA, breakfastA ?? '']) {
      expect(await answer(await optionsOf(b(), key))).toEqual(baseOptions);
      const optsA = await optionIds(a(), key);
      expect(await answer(await patch(b(), key, optsA[0] ?? 'qualquer', w.rev))).toEqual(basePatch);
    }
    // A, likewise, cannot touch B's lone lunch.
    expect(await answer(await optionsOf(a(), aloneB))).toEqual(baseOptions);
    expect(await rows()).toEqual(before);
  });

  it("with B's personal meals hidden, A's options never depend on B's lone lunch", async () => {
    await seedRecipes();
    // More dishes than the week uses, so the ranking could tell a hidden dish apart.
    for (let i = 0; i < 10; i++) {
      const res = await api(a().app, 'POST', '/api/recipes', {
        cookie: a().cookie,
        body: { content: recipe(`Arroz extra ${String(i)}`, { totalMinutes: 25 + i }) },
      });
      expect(res.status).toBe(201);
    }
    await lunchboxRoutine();
    const off = await api(b().app, 'PATCH', '/api/me/sharing', {
      cookie: b().cookie,
      body: { personalMeals: false },
    });
    expect(off.status).toBe(200);
    const w = await generate();
    const aloneB = `${TODAY}:lunch:individual:${hh.ids.personB}`;
    const keys = [dinnerKey, `${TODAY}:lunch:lunchbox:${hh.ids.personA}`];
    const answers = async () =>
      Promise.all(keys.map(async (k) => (await optionsOf(a(), k)).text()));
    const before = await answers();
    const [pick] = await optionIds(b(), aloneB);
    expect(pick).toBeDefined();
    const res = await patch(b(), aloneB, pick ?? '', w.rev);
    expect(res.status).toBe(200);
    expect((await storedDoc()).meals.find((m) => m.key === aloneB)?.recipeId).toBe(pick);
    expect(await answers()).toEqual(before);
  });

  it("B's private plan arriving after generation never shows on A's own meals; unlisted shared ids are NOT_AN_OPTION only", async () => {
    const ids = await seedRecipes();
    await lunchboxRoutine();
    const w = await generate();
    const boxA = `${TODAY}:lunch:lunchbox:${hh.ids.personA}`;
    const breakfastA =
      (await storedPerson(hh.ids.personA)).meals.find((m) => m.recipeId !== null)?.key ?? '';
    const own = [boxA, breakfastA];
    const answers = async () => Promise.all(own.map(async (k) => (await optionsOf(a(), k)).text()));
    // A new dish after planning; then B's plan allows no rice (the stored week already breaks it)
    // and no soup.
    const soup = await api(a().app, 'POST', '/api/recipes', {
      cookie: a().cookie,
      body: { content: recipe('Sopa de legumes', { tags: ['soup', 'packable'] }) },
    });
    expect(soup.status).toBe(201);
    const soupId = ((await soup.json()) as { id: string }).id;
    const before = await answers();
    const sdbB = scopedDb(t.db, await scopeForPerson(t.db, hh.ids.personB));
    await seedActivePlan(
      sdbB,
      {
        ...SYNTHETIC_PLAN,
        rules: [
          ...SYNTHETIC_PLAN.rules,
          ...(['rice', 'soup'] as const).map((tag) => ({
            kind: 'count' as const,
            id: `sem-${tag}`,
            subject: { type: 'tag' as const, id: tag },
            per: 'week' as const,
            max: 0,
            text: 'Sem isto',
          })),
        ],
      },
      '2026-02-01',
    );
    // A's own lunch box and breakfast: the same options, byte for byte, and A's swaps go through.
    expect(await answers()).toEqual(before);
    const [pick] = await optionIds(a(), breakfastA);
    const res = await patch(a(), breakfastA, pick ?? '', w.rev);
    expect(res.status).toBe(200);
    const [box] = await optionIds(a(), boxA);
    expect((await patch(a(), boxA, box ?? '', w.rev)).status).toBe(200);

    // The shared dinner: the soup would add to B's plan, so it is not listed, and every unlisted
    // id answers the same NOT_AN_OPTION (never OTHERS_CELL), writing nothing.
    const w2 = await view(await get(a()));
    const listed = await optionIds(a(), dinnerKey);
    expect(listed).not.toContain(soupId);
    const beforeRows = await rows();
    for (const id of [...ids, soupId, 'nao-existe'].filter((id) => !listed.includes(id))) {
      const r = await patch(a(), dinnerKey, id, w2.rev);
      expect(r.status).toBe(409);
      const text = await r.text();
      expect(JSON.parse(text)).toEqual({ code: 'NOT_AN_OPTION' });
      expect(text).not.toContain(hh.ids.personB);
    }
    expect(await rows()).toEqual(beforeRows);
  });

  it("409 OTHERS_CELL when only B's private plan refuses A's pick: no key, rule or member, nothing written", async () => {
    await seedRecipes();
    const w = await generate();
    // A soup dish arrives; B's plan then allows no soup at all (private rule id and text).
    const soup = await api(a().app, 'POST', '/api/recipes', {
      cookie: a().cookie,
      body: { content: recipe('Sopa de legumes', { tags: ['soup', 'packable'] }) },
    });
    expect(soup.status).toBe(201);
    const soupId = ((await soup.json()) as { id: string }).id;
    const listed = await optionIds(a(), dinnerKey);
    expect(listed).toContain(soupId);
    const sdbB = scopedDb(t.db, await scopeForPerson(t.db, hh.ids.personB));
    await seedActivePlan(
      sdbB,
      {
        ...SYNTHETIC_PLAN,
        rules: [
          ...SYNTHETIC_PLAN.rules,
          {
            kind: 'count' as const,
            id: 'regra-privada-sopa',
            subject: { type: 'tag' as const, id: 'soup' },
            per: 'week' as const,
            max: 0,
            text: 'Texto privado da B',
          },
        ],
      },
      '2026-02-01',
    );
    // Without the race the soup is simply no longer listed (NOT_AN_OPTION).
    expect(await optionIds(a(), dinnerKey)).not.toContain(soupId);
    const before = await rows();
    race.on = true;
    const res = await patch(a(), dinnerKey, soupId, w.rev);
    expect(res.status).toBe(409);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ code: 'OTHERS_CELL' });
    for (const secret of [
      hh.ids.personB,
      'regra-privada-sopa',
      'Texto privado da B',
      'soup',
      dinnerKey,
      soupId,
    ])
      expect(text).not.toContain(secret);
    expect(await rows()).toEqual(before);
  });

  it("a swap of one's own lunch box clears no approval", async () => {
    await seedRecipes();
    await lunchboxRoutine();
    const w = await generate();
    const boxA = `${TODAY}:lunch:lunchbox:${hh.ids.personA}`;
    expect((await approve(b(), w.rev)).status).toBe(200);
    const [pick] = await optionIds(a(), boxA);
    const res = await patch(a(), boxA, pick ?? '', w.rev + 1);
    expect(res.status).toBe(200);
    expect((await view(res)).members.map((m) => m.approved)).toEqual([false, true]);
  });

  it("an own personal-meal swap writes only the caller's row; B's bytes stay identical", async () => {
    await seedRecipes();
    const w = await generate();
    const bBefore = await (await get(b())).text();
    const before = await rows();
    const key = (await storedPerson(hh.ids.personA)).meals.find((m) => m.recipeId !== null)?.key;
    const [pick] = await optionIds(a(), key ?? '');
    expect(pick).toBeDefined();
    const res = await patch(a(), key ?? '', pick ?? '', w.rev);
    expect(res.status).toBe(200);
    const mine = await view(res);
    expect(mine.rev).toBe(w.rev);
    expect(mine.mine.meals.find((m) => m.key === key)?.recipeId).toBe(pick);
    const after = await rows();
    expect(after.plans).toEqual(before.plans);
    const other = (r: Rows) => r.persons.filter((p) => p.person_id !== hh.ids.personA);
    expect(other(after)).toEqual(other(before));
    expect(after.persons.find((p) => p.person_id === hh.ids.personA)?.rev).toBe(2);
    expect(await (await get(b())).text()).toBe(bBefore);
  });

  it('C (H2) only ever reaches H2: no week there, and H1 rows never change', async () => {
    await seedRecipes();
    const w = await generate();
    const before = await rows();
    const [pick] = await optionIds(a(), dinnerKey);
    for (const res of [
      await optionsOf(c(), dinnerKey),
      await patch(c(), dinnerKey, pick ?? '', w.rev),
    ]) {
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ code: 'WEEK_NOT_FOUND' });
    }
    expect(await rows()).toEqual(before);
  });

  it("own plan-fit badges reach only the planner's own view", async () => {
    await seedRecipes();
    const sdbA = scopedDb(t.db, await scopeForPerson(t.db, hh.ids.personA));
    await seedActivePlan(sdbA, SYNTHETIC_PLAN, '2026-02-01');
    await generate();
    const aView = await view(await get(a()));
    const own = new Set([
      ...aView.meals.filter((m) => m.eaters.includes(hh.ids.personA)).map((m) => m.key),
      ...aView.mine.meals.map((m) => m.key),
    ]);
    expect(Object.keys(aView.mine.fits).length).toBeGreaterThan(0);
    for (const [k, v] of Object.entries(aView.mine.fits)) {
      expect(own.has(k)).toBe(true);
      expect(['within', 'outside', 'unverified']).toContain(v);
    }
    expect((await view(await get(b()))).mine.fits).toEqual({});
  });
});

describe('032a stored leftovers', () => {
  it('a stored week with a leftover lunch box still passes the swap gate', async () => {
    await seedRecipes();
    await lunchboxRoutine();
    const w = await generate();
    // A Thursday lunch box reheats Wednesday's shared dinner (a user edit or an MCP week).
    const box = `2026-03-05:lunch:lunchbox:${hh.ids.personA}`;
    const doc = await storedDoc();
    const source = doc.meals.find((m) => m.key === dinnerKey);
    expect(source?.recipeId).toBeTruthy();
    expect(doc.meals.some((m) => m.key === box)).toBe(true);
    const meals = doc.meals.map((m) =>
      m.key === dinnerKey
        ? { ...m, cooksFor: [dinnerKey, box] }
        : m.key === box
          ? {
              ...m,
              recipeId: source?.recipeId ?? null,
              leftoverOf: dinnerKey,
              cooksFor: [],
              why: [...m.why, 'leftover'],
            }
          : m,
    );
    const edited = { ...doc, meals };
    expect(loadWeekDoc(edited, [hh.ids.personA, hh.ids.personB]).ok).toBe(true);
    await t.query(
      `update week_plan set doc = '${JSON.stringify(edited).replaceAll("'", "''")}' where start = '${THIS}'`,
    );
    // Another cell's swap re-gates the whole stored week, leftover included.
    const other = '2026-03-06:dinner:shared:all';
    const [pick] = await optionIds(a(), other);
    expect(pick).toBeDefined();
    const res = await patch(a(), other, pick ?? '', w.rev);
    expect(res.status).toBe(200);
    expect((await storedDoc()).meals.find((m) => m.key === box)?.leftoverOf).toBe(dinnerKey);
  });
});
