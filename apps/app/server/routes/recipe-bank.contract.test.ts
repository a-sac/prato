/**
 * Spec 027b contract tests (AC9, AC10 and privacy): the read-only bank routes and
 * `POST /api/recipes { fromBank }`, on pglite with synthetic households (H1: A and B, H2: C).
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../db/test/pglite.ts';
import { api, seedLinkedHouseholds, type Household } from '../http/test/api.ts';
import { recipeBank } from '../recipes/bank.ts';
import { RECIPE_LIMIT } from '../recipes/store.ts';

let t: TestDb;
let hh: Household;

beforeEach(async () => {
  t = await createTestDb();
  hh = await seedLinkedHouseholds(t.db);
});
afterEach(async () => {
  await t.close();
});

const a = () => ({ app: hh.h.app, cookie: hh.cookies.a });
const b = () => ({ app: hh.h.app, cookie: hh.cookies.b });
const c = () => ({ app: hh.hc.app, cookie: hh.cookies.c });
type Who = ReturnType<typeof a>;

const list = (who: Who) => api(who.app, 'GET', '/api/recipe-bank', { cookie: who.cookie });
const detail = (who: Who, id: string) =>
  api(who.app, 'GET', `/api/recipe-bank/${id}`, { cookie: who.cookie });
const add = (who: Who, fromBank: unknown) =>
  api(who.app, 'POST', '/api/recipes', { cookie: who.cookie, body: { fromBank } });
const json = async <T>(res: Response) => (await res.json()) as T;

interface Item {
  id: string;
  name: string;
  meals: string[];
  tags: string[];
  protein: string;
  totalMinutes: number;
  effort: string;
  hasBimby: boolean;
  contains: string[];
  addedId: string | null;
}

const ids = [...recipeBank().keys()];
const [FIRST = '', SECOND = ''] = ids;

describe('GET /api/recipe-bank', () => {
  it('lists every entry by normalised name with the documented shape', async () => {
    const res = await list(a());
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const { items } = await json<{ items: Item[] }>(res);
    expect(items).toHaveLength(ids.length);
    expect(new Set(items.map((i) => i.id))).toEqual(new Set(ids));
    expect(Object.keys(items[0] ?? {}).sort()).toEqual(
      [
        'addedId',
        'contains',
        'effort',
        'hasBimby',
        'id',
        'meals',
        'name',
        'protein',
        'tags',
        'totalMinutes',
      ].sort(),
    );
    const keys = items.map((i) => i.name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase());
    expect(keys).toEqual([...keys].sort());
    expect(items.every((i) => i.addedId === null)).toBe(true);
  });

  it('requires a session', async () => {
    const res = await api(hh.h.app, 'GET', '/api/recipe-bank');
    expect(res.status).toBe(401);
  });
});

describe('GET /api/recipe-bank/:id', () => {
  it('returns the content with derived allergens and coverage', async () => {
    const res = await detail(a(), FIRST);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const { recipe } = await json<{
      recipe: {
        id: string;
        content: { name: string };
        derived: { contains: string[]; coverage: { total: number; mapped: number } };
        addedId: string | null;
      };
    }>(res);
    expect(recipe.id).toBe(FIRST);
    expect(recipe.content.name).toBe(recipeBank().get(FIRST)?.content.name);
    expect(Array.isArray(recipe.derived.contains)).toBe(true);
    expect(recipe.derived.coverage.total).toBeGreaterThan(0);
    expect(recipe.addedId).toBeNull();
  });

  it('answers 404 BANK_RECIPE_NOT_FOUND for an unknown id', async () => {
    const res = await detail(a(), 'nao-existe');
    expect(res.status).toBe(404);
    expect(await json(res)).toEqual({ code: 'BANK_RECIPE_NOT_FOUND' });
  });
});

describe('POST /api/recipes { fromBank }', () => {
  it('copies the entry as a snapshot (201, rev 1) and addedId follows it', async () => {
    const res = await add(a(), FIRST);
    expect(res.status).toBe(201);
    const { id, rev } = await json<{ id: string; rev: number }>(res);
    expect(rev).toBe(1);

    const got = await json<{
      recipe: { origin: string; content: { name: string; ingredients: { foodId?: string }[] } };
    }>(await api(a().app, 'GET', `/api/recipes/${id}`, { cookie: a().cookie }));
    expect(got.recipe.origin).toBe('bank');
    expect(got.recipe.content.name).toBe(recipeBank().get(FIRST)?.content.name);

    const items = (await json<{ items: Item[] }>(await list(b()))).items;
    expect(items.find((i) => i.id === FIRST)?.addedId).toBe(id);
    const d = await json<{ recipe: { addedId: string } }>(await detail(b(), FIRST));
    expect(d.recipe.addedId).toBe(id);
  });

  it('a second add is 409 RECIPE_ALREADY_ADDED with the same id', async () => {
    const first = await json<{ id: string }>(await add(a(), FIRST));
    const res = await add(b(), FIRST);
    expect(res.status).toBe(409);
    expect(await json(res)).toEqual({ code: 'RECIPE_ALREADY_ADDED', id: first.id });
  });

  it('parallel adds give one 201 and one 409', async () => {
    const [x, y] = await Promise.all([add(a(), FIRST), add(b(), FIRST)]);
    expect([x.status, y.status].sort()).toEqual([201, 409]);
    const loser = x.status === 409 ? x : y;
    expect((await json<{ code: string }>(loser)).code).toBe('RECIPE_ALREADY_ADDED');
  });

  it('after archiving the copy addedId is null again and a new add works', async () => {
    const first = await json<{ id: string }>(await add(a(), FIRST));
    await api(a().app, 'DELETE', `/api/recipes/${first.id}`, { cookie: a().cookie });
    const items = (await json<{ items: Item[] }>(await list(a()))).items;
    expect(items.find((i) => i.id === FIRST)?.addedId).toBeNull();
    const again = await add(a(), FIRST);
    expect(again.status).toBe(201);
    expect((await json<{ id: string }>(again)).id).not.toBe(first.id);
  });

  it('a name clash with an own recipe is 409 RECIPE_NAME_TAKEN', async () => {
    const entry = recipeBank().get(FIRST);
    const own = await api(a().app, 'POST', '/api/recipes', {
      cookie: a().cookie,
      body: { content: entry?.content },
    });
    expect(own.status).toBe(201);
    const res = await add(a(), FIRST);
    expect(res.status).toBe(409);
    expect(await json(res)).toEqual({ code: 'RECIPE_NAME_TAKEN' });
  });

  it('is 409 RECIPE_LIMIT at the household limit', async () => {
    await t.query(
      `insert into recipe (household_id, content, name_key)
       select '${hh.ids.h1}', '{}'::jsonb, 'r' || g from generate_series(1, ${String(RECIPE_LIMIT)}) g`,
    );
    const res = await add(a(), FIRST);
    expect(res.status).toBe(409);
    expect(await json(res)).toEqual({ code: 'RECIPE_LIMIT' });
  });

  it('needs exactly one of content and fromBank', async () => {
    const both = await api(a().app, 'POST', '/api/recipes', {
      cookie: a().cookie,
      body: { fromBank: FIRST, content: recipeBank().get(FIRST)?.content },
    });
    expect(both.status).toBe(400);
    expect(await json(both)).toEqual({ code: 'INVALID_BODY' });
    const neither = await api(a().app, 'POST', '/api/recipes', { cookie: a().cookie, body: {} });
    expect(neither.status).toBe(400);
    for (const bad of [1, null, ['x'], {}]) {
      expect((await add(a(), bad)).status).toBe(400);
    }
  });

  it('answers 404 BANK_RECIPE_NOT_FOUND for an unknown id', async () => {
    const res = await add(a(), 'nao-existe');
    expect(res.status).toBe(404);
    expect(await json(res)).toEqual({ code: 'BANK_RECIPE_NOT_FOUND' });
  });
});

describe('privacy', () => {
  it("another household's add never changes a caller's bytes", async () => {
    const before = await (await list(c())).text();
    const beforeDetail = await (await detail(c(), FIRST)).text();
    expect((await add(a(), FIRST)).status).toBe(201);
    expect(await (await list(c())).text()).toBe(before);
    expect(await (await detail(c(), FIRST)).text()).toBe(beforeDetail);
    expect(before).not.toContain('"addedId":"');
  });

  it('a household can add what another already added', async () => {
    const x = await json<{ id: string }>(await add(a(), FIRST));
    const y = await add(c(), FIRST);
    expect(y.status).toBe(201);
    expect((await json<{ id: string }>(y)).id).not.toBe(x.id);
  });

  it('an add writes one recipe row, in the caller household only', async () => {
    const rows = () =>
      t.query<{ household_id: string; n: number }>(
        `select household_id, count(*)::int as n from recipe group by 1`,
      );
    expect(await rows()).toEqual([]);
    await add(a(), SECOND);
    expect(await rows()).toEqual([{ household_id: hh.ids.h1, n: 1 }]);
  });

  it('the bank JSON is never imported by client code', () => {
    const walk = (dir: string): string[] =>
      readdirSync(dir).flatMap((f) => {
        const p = join(dir, f);
        return statSync(p).isDirectory()
          ? walk(p)
          : /\.(ts|tsx)$/.test(p) && !/\.test\.tsx?$/.test(p)
            ? [p]
            : [];
      });
    const src = new URL('../../src', import.meta.url).pathname;
    for (const f of walk(src)) {
      expect(readFileSync(f, 'utf8'), f).not.toMatch(/content\/recipes|server\/recipes\/bank/);
    }
  });
});
