import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../db/test/pglite.ts';
import { api, seedLinkedHouseholds, type Household } from '../http/test/api.ts';
import { SENSITIVITIES } from '@prato/domain';
import { foodReference } from '../foods/catalog.ts';
import {
  editIngredientName,
  emptyRecipeForm,
  fromRecipeContent,
  toRecipeContent,
} from '../../src/recipes/editor-form.ts';
import { MAX_BODY_BYTES, MAX_RECIPES } from './recipes.ts';

let t: TestDb;
let hh: Household;

beforeEach(async () => {
  t = await createTestDb();
  hh = await seedLinkedHouseholds(t.db);
});
afterEach(async () => {
  await t.close();
});

const MARK = '§marca§';

function recipe(name = 'Arroz simples', over: Record<string, unknown> = {}) {
  return {
    v: 1,
    name,
    servings: 2,
    meals: ['lunch'],
    totalMinutes: 30,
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

const a = () => ({ app: hh.h.app, cookie: hh.cookies.a });
const b = () => ({ app: hh.h.app, cookie: hh.cookies.b });
const c = () => ({ app: hh.hc.app, cookie: hh.cookies.c });
type Who = ReturnType<typeof a>;

const create = (who: Who, content: unknown) =>
  api(who.app, 'POST', '/api/recipes', { cookie: who.cookie, body: { content } });
const json = async <T>(res: Response) => (await res.json()) as T;

async function createOk(who: Who, name?: string): Promise<string> {
  const res = await create(who, recipe(name));
  expect(res.status).toBe(201);
  return (await json<{ id: string }>(res)).id;
}

describe('create and read', () => {
  it('creates (201, rev 1), links foods and lists it', async () => {
    const res = await create(a(), recipe());
    expect(res.status).toBe(201);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const { id, rev } = await json<{ id: string; rev: number }>(res);
    expect(rev).toBe(1);

    const got = await api(a().app, 'GET', `/api/recipes/${id}`, { cookie: a().cookie });
    expect(got.status).toBe(200);
    const body = await json<{
      recipe: {
        id: string;
        rev: number;
        origin: string;
        archived: boolean;
        content: { ingredients: { foodId?: string }[] };
        derived: { contains: string[]; coverage: { total: number; mapped: number } };
      };
    }>(got);
    expect(body.recipe).toMatchObject({ id, rev: 1, origin: 'own', archived: false });
    expect(body.recipe.content.ingredients[0]?.foodId).toBe('arroz-cozido');
    expect(body.recipe.derived.contains).toEqual([]);
    expect(body.recipe.derived.coverage).toMatchObject({ total: 1, mapped: 1 });

    const list = await api(a().app, 'GET', '/api/recipes', { cookie: a().cookie });
    expect(await json(list)).toEqual({
      items: [
        {
          id,
          name: 'Arroz simples',
          tags: ['rice'],
          totalMinutes: 30,
          effort: 'easy',
          hasBimby: false,
          origin: 'own',
          rev: 1,
        },
      ],
    });
  });

  it('normalises CRLF and trims before validating', async () => {
    const res = await create(a(), recipe('  Sopa  ', { steps: [' Passo um\r\nPasso dois '] }));
    expect(res.status).toBe(201);
    const { id } = await json<{ id: string }>(res);
    const got = await json<{ recipe: { content: { name: string; steps: string[] } } }>(
      await api(a().app, 'GET', `/api/recipes/${id}`, { cookie: a().cookie }),
    );
    expect(got.recipe.content.name).toBe('Sopa');
    expect(got.recipe.content.steps).toEqual(['Passo um\nPasso dois']);
  });

  it('lists by name and only unarchived', async () => {
    await createOk(a(), 'Zebra');
    await createOk(a(), 'Alface');
    const gone = await createOk(a(), 'Meio');
    await api(a().app, 'DELETE', `/api/recipes/${gone}`, { cookie: a().cookie });
    const list = await json<{ items: { name: string }[] }>(
      await api(a().app, 'GET', '/api/recipes', { cookie: a().cookie }),
    );
    expect(list.items.map((i) => i.name)).toEqual(['Alface', 'Zebra']);
  });
});

describe('026c: documents built by the create form', () => {
  it('accepts the form output: linked row without a choice, free-text row with one', async () => {
    const { content, issues } = toRecipeContent({
      ...emptyRecipeForm(),
      name: 'Prato do formulário',
      servings: '2',
      totalMinutes: '30',
      activeMinutes: '10',
      effort: 'easy',
      protein: 'none',
      ingredients: [
        {
          key: 'i1',
          name: 'Arroz cozido',
          qty: '200',
          unit: 'g',
          choice: 'unset',
          contains: [],
          gramsEach: '',
        },
        {
          key: 'i2',
          name: 'Molho sintético',
          qty: '',
          unit: 'qb',
          choice: 'some',
          contains: ['soy'],
          gramsEach: '',
        },
      ],
      steps: [{ id: 's1', text: 'Misturar.\r\nServir.' }],
    });
    expect(issues).toEqual([]);
    const res = await create(a(), content);
    expect(res.status).toBe(201);
    const { id } = await json<{ id: string }>(res);
    const got = await json<{ recipe: { derived: { contains: string[] } } }>(
      await api(a().app, 'GET', `/api/recipes/${id}`, { cookie: a().cookie }),
    );
    expect(got.recipe.derived.contains).toContain('soy');
  });

  it('an unlinkable free-text row with no allergen choice is 400 missingContains at its path', async () => {
    const { content } = toRecipeContent({
      ...emptyRecipeForm(),
      name: 'Prato sem alergénios',
      servings: '2',
      totalMinutes: '30',
      activeMinutes: '10',
      effort: 'easy',
      protein: 'none',
      ingredients: [
        {
          key: 'i1',
          name: 'Arroz cozido',
          qty: '200',
          unit: 'g',
          choice: 'unset',
          contains: [],
          gramsEach: '',
        },
        {
          key: 'i2',
          name: 'Molho sintético',
          qty: '1',
          unit: 'g',
          choice: 'unset',
          contains: [],
          gramsEach: '',
        },
      ],
      steps: [{ id: 's1', text: 'Misturar.' }],
    });
    const res = await create(a(), content);
    expect(res.status).toBe(400);
    const body = await json<{ code: string; issues: { code: string; path: string }[] }>(res);
    expect(body.code).toBe('INVALID_RECIPE');
    expect(body.issues).toContainEqual({
      code: 'missingContains',
      path: 'ingredients[1].contains',
    });
  });
});

describe('026e: documents built by the edit form', () => {
  interface Stored {
    recipe: { rev: number; content: Parameters<typeof fromRecipeContent>[0] };
  }
  const read = async (id: string) =>
    (await json<Stored>(await api(a().app, 'GET', `/api/recipes/${id}`, { cookie: a().cookie })))
      .recipe;
  const put = (id: string, content: unknown, rev: number) =>
    api(a().app, 'PUT', `/api/recipes/${id}`, { cookie: a().cookie, body: { content, rev } });

  const rich = () =>
    recipe('Prato completo', {
      equipment: ['oven', 'bimby'],
      tags: ['rice', 'stewed'],
      bimby: { steps: ['Programar 20 min.'], totalMinutes: 25, activeMinutes: 5 },
      notes: 'Melhor no dia seguinte.',
      source: { label: 'Caderno', url: 'https://example.com/x' },
      ingredients: [
        { key: 'arroz', name: 'Arroz cozido', qty: 200, unit: 'g' },
        { key: 'raiz', name: 'Raiz sintética', qty: 2, unit: 'unit', gramsEach: 100, contains: [] },
        { key: 'molho', name: 'Molho sintético', qty: null, unit: 'g', contains: ['soy'] },
      ],
    });

  it('saving without touching anything keeps every carried field', async () => {
    const created = await create(a(), rich());
    expect(created.status).toBe(201);
    const { id } = await json<{ id: string }>(created);
    const before = await read(id);
    const built = toRecipeContent(fromRecipeContent(before.content));
    expect(built.issues).toEqual([]);
    expect((await put(id, built.content, before.rev)).status).toBe(200);
    const after = await read(id);
    expect(after.content).toEqual(before.content);
    expect(after.rev).toBe(before.rev + 1);
  });

  it('a linked row renamed to an unlinkable name with no choice is 400 missingContains', async () => {
    const { id } = await json<{ id: string }>(await create(a(), rich()));
    const before = await read(id);
    const form = fromRecipeContent(before.content);
    const [first, ...rest] = form.ingredients;
    if (!first) throw new Error('no row');
    const renamed = { ...editIngredientName(first, 'Algo sem catálogo'), choice: 'unset' as const };
    const built = toRecipeContent({ ...form, ingredients: [renamed, ...rest] });
    const res = await put(id, built.content, before.rev);
    expect(res.status).toBe(400);
    const body = await json<{ issues: { code: string; path: string }[] }>(res);
    expect(body.issues).toContainEqual({
      code: 'missingContains',
      path: 'ingredients[0].contains',
    });
  });

  it('a row renamed to a catalog food keeps that food allergens despite "none"', async () => {
    const { id } = await json<{ id: string }>(await create(a(), rich()));
    const before = await read(id);
    const form = fromRecipeContent(before.content);
    const [first, ...rest] = form.ingredients;
    if (!first) throw new Error('no row');
    const renamed = { ...editIngredientName(first, 'Massa cozida'), choice: 'none' as const };
    const built = toRecipeContent({ ...form, ingredients: [renamed, ...rest] });
    expect((await put(id, built.content, before.rev)).status).toBe(200);
    const got = await json<{ recipe: { derived: { contains: string[] } } }>(
      await api(a().app, 'GET', `/api/recipes/${id}`, { cookie: a().cookie }),
    );
    expect(got.recipe.derived.contains).toContain('gluten');
  });

  it('a stored foodId missing from the catalog is 400 unknownFoodId at its foodId path', async () => {
    const { id } = await json<{ id: string }>(await create(a(), rich()));
    const before = await read(id);
    const [first, ...others] = before.content.ingredients;
    if (!first) throw new Error('no row');
    const content = {
      ...before.content,
      ingredients: [{ ...first, foodId: 'nao-existe-no-catalogo' }, ...others],
    };
    const res = await put(id, toRecipeContent(fromRecipeContent(content)).content, before.rev);
    expect(res.status).toBe(400);
    const body = await json<{ issues: { code: string; path: string }[] }>(res);
    expect(body.issues).toContainEqual({ code: 'unknownFoodId', path: 'ingredients[0].foodId' });
  });
});

describe('errors', () => {
  it('400 INVALID_RECIPE with codes and paths only, never text', async () => {
    const res = await create(a(), recipe(MARK, { servings: 0, extra: MARK }));
    expect(res.status).toBe(400);
    const text = await res.text();
    expect(text).not.toContain(MARK);
    const body = JSON.parse(text) as { code: string; issues: { code: string; path: string }[] };
    expect(body.code).toBe('INVALID_RECIPE');
    expect(body.issues.map((i) => i.code)).toEqual(
      expect.arrayContaining(['outOfBounds', 'unknownKey']),
    );
  });

  it('PUT 400 INVALID_RECIPE with codes and paths only, never text', async () => {
    const id = await createOk(a());
    const res = await api(a().app, 'PUT', `/api/recipes/${id}`, {
      cookie: a().cookie,
      body: { content: recipe(MARK, { servings: 0, extra: MARK }), rev: 1 },
    });
    expect(res.status).toBe(400);
    const text = await res.text();
    expect(text).not.toContain(MARK);
    expect((JSON.parse(text) as { code: string }).code).toBe('INVALID_RECIPE');
  });

  it('PUT 413 above the body cap', async () => {
    const id = await createOk(a());
    const res = await api(a().app, 'PUT', `/api/recipes/${id}`, {
      cookie: a().cookie,
      body: { content: recipe('Grande', { notes: 'x'.repeat(MAX_BODY_BYTES) }), rev: 1 },
    });
    expect(res.status).toBe(413);
    expect(await json(res)).toEqual({ code: 'PAYLOAD_TOO_LARGE' });
  });

  it('400 INVALID_RECIPE for non-object content and bad shapes (total)', async () => {
    for (const content of [null, 5, 'x', [], { ingredients: 'x' }, { ingredients: [1] }]) {
      const res = await create(a(), content);
      expect(res.status).toBe(400);
      expect((await json<{ code: string }>(res)).code).toBe('INVALID_RECIPE');
    }
  });

  it('400 INVALID_BODY for malformed JSON, unknown keys or a missing content', async () => {
    const bad = await api(a().app, 'POST', '/api/recipes', {
      cookie: a().cookie,
      headers: { 'content-type': 'application/json' },
    });
    expect(bad.status).toBe(400);
    for (const body of [{}, { content: recipe(), extra: 1 }]) {
      const res = await api(a().app, 'POST', '/api/recipes', { cookie: a().cookie, body });
      expect(res.status).toBe(400);
      expect(await json(res)).toEqual({ code: 'INVALID_BODY' });
    }
    const id = await createOk(a());
    for (const body of [
      { content: recipe() },
      { content: recipe(), rev: 0 },
      { content: recipe(), rev: 1.5 },
      { content: recipe(), rev: 1, x: 1 },
    ]) {
      const res = await api(a().app, 'PUT', `/api/recipes/${id}`, { cookie: a().cookie, body });
      expect(res.status).toBe(400);
    }
  });

  it('413 above the body cap', async () => {
    const res = await create(a(), recipe('Grande', { notes: 'x'.repeat(MAX_BODY_BYTES) }));
    expect(res.status).toBe(413);
  });

  it('404 RECIPE_NOT_FOUND is identical for unknown, malformed and foreign ids', async () => {
    const mine = await createOk(a());
    const unknown = '00000000-0000-4000-8000-000000000000';
    const responses: string[] = [];
    for (const id of [unknown, 'not-a-uuid', mine]) {
      for (const [method, path, body] of [
        ['GET', `/api/recipes/${id}`, undefined],
        ['PUT', `/api/recipes/${id}`, { content: recipe('Outra'), rev: 1 }],
        ['DELETE', `/api/recipes/${id}`, undefined],
        ['POST', `/api/recipes/${id}/restore`, undefined],
      ] as const) {
        const res = await api(c().app, method, path, { cookie: c().cookie, body });
        expect(res.status).toBe(404);
        responses.push(await res.text());
      }
    }
    expect(new Set(responses)).toEqual(new Set(['{"code":"RECIPE_NOT_FOUND"}']));
  });

  it('409 RECIPE_NAME_TAKEN for the same normalised name, also via update', async () => {
    await createOk(a(), 'Arroz de pato');
    const dup = await create(b(), recipe('arroz  DE pato'));
    expect(dup.status).toBe(409);
    expect(await json(dup)).toEqual({ code: 'RECIPE_NAME_TAKEN' });
    const other = await createOk(a(), 'Outro');
    const put = await api(a().app, 'PUT', `/api/recipes/${other}`, {
      cookie: a().cookie,
      body: { content: recipe('ARROZ DE PATO'), rev: 1 },
    });
    expect(put.status).toBe(409);
    expect(await json(put)).toEqual({ code: 'RECIPE_NAME_TAKEN' });
  });

  it('409 RECIPE_LIMIT at 800 unarchived recipes', async () => {
    const hid = hh.ids.h1;
    await t.query(
      `insert into recipe (household_id, content, name_key)
       select '${hid}', '{}'::jsonb, 'r' || g from generate_series(1, ${String(MAX_RECIPES)}) g`,
    );
    const res = await create(a(), recipe('Mais uma'));
    expect(res.status).toBe(409);
    expect(await json(res)).toEqual({ code: 'RECIPE_LIMIT' });
  });
});

describe('restore limit', () => {
  it('409 RECIPE_LIMIT restoring with 800 live rows', async () => {
    const id = await createOk(a(), 'Arquivada');
    await api(a().app, 'DELETE', `/api/recipes/${id}`, { cookie: a().cookie });
    await t.query(
      `insert into recipe (household_id, content, name_key)
       select '${hh.ids.h1}', '{}'::jsonb, 'r' || g from generate_series(1, ${String(MAX_RECIPES)}) g`,
    );
    const res = await api(a().app, 'POST', `/api/recipes/${id}/restore`, { cookie: a().cookie });
    expect(res.status).toBe(409);
    expect(await json(res)).toEqual({ code: 'RECIPE_LIMIT' });
  });
});

describe('update (compare-and-swap)', () => {
  it('bumps rev; a stale rev is 409 RECIPE_STALE', async () => {
    const id = await createOk(a());
    const put = (rev: number, name: string) =>
      api(b().app, 'PUT', `/api/recipes/${id}`, {
        cookie: b().cookie,
        body: { content: recipe(name), rev },
      });
    const ok = await put(1, 'Primeira');
    expect(ok.status).toBe(200);
    expect(await json(ok)).toEqual({ rev: 2 });
    const stale = await put(1, 'Segunda');
    expect(stale.status).toBe(409);
    expect(await json(stale)).toEqual({ code: 'RECIPE_STALE' });
  });

  it('a race on the same rev yields exactly one 200 and one 409', async () => {
    const id = await createOk(a());
    const send = (who: Who, name: string) =>
      api(who.app, 'PUT', `/api/recipes/${id}`, {
        cookie: who.cookie,
        body: { content: recipe(name), rev: 1 },
      });
    const res = await Promise.all([send(a(), 'Versao A'), send(b(), 'Versao B')]);
    expect(res.map((r) => r.status).sort()).toEqual([200, 409]);
  });

  it('refuses to edit an archived recipe (409 RECIPE_ARCHIVED)', async () => {
    const id = await createOk(a());
    await api(a().app, 'DELETE', `/api/recipes/${id}`, { cookie: a().cookie });
    const res = await api(a().app, 'PUT', `/api/recipes/${id}`, {
      cookie: a().cookie,
      body: { content: recipe('Nova'), rev: 1 },
    });
    expect(res.status).toBe(409);
    expect(await json(res)).toEqual({ code: 'RECIPE_ARCHIVED' });
  });
});

describe('archive and restore', () => {
  it('archives (204, idempotent), keeps the row readable, restores', async () => {
    const id = await createOk(a());
    for (let i = 0; i < 2; i++) {
      const del = await api(a().app, 'DELETE', `/api/recipes/${id}`, { cookie: a().cookie });
      expect(del.status).toBe(204);
    }
    const got = await json<{ recipe: { archived: boolean } }>(
      await api(a().app, 'GET', `/api/recipes/${id}`, { cookie: a().cookie }),
    );
    expect(got.recipe.archived).toBe(true);
    const res = await api(a().app, 'POST', `/api/recipes/${id}/restore`, { cookie: a().cookie });
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ rev: 1 });
    const again = await api(a().app, 'POST', `/api/recipes/${id}/restore`, { cookie: a().cookie });
    expect(again.status).toBe(200);
  });

  it('frees the name while archived; restoring into a taken name is 409', async () => {
    const first = await createOk(a(), 'Caldo verde');
    await api(a().app, 'DELETE', `/api/recipes/${first}`, { cookie: a().cookie });
    await createOk(a(), 'Caldo verde');
    const res = await api(a().app, 'POST', `/api/recipes/${first}/restore`, { cookie: a().cookie });
    expect(res.status).toBe(409);
    expect(await json(res)).toEqual({ code: 'RECIPE_NAME_TAKEN' });
  });
});

describe('privacy between households', () => {
  it('A and B share the same rows; C sees none and changes nothing', async () => {
    const id = await createOk(a(), 'Receita da casa');
    const seenByB = await json<{ items: { id: string }[] }>(
      await api(b().app, 'GET', '/api/recipes', { cookie: b().cookie }),
    );
    expect(seenByB.items.map((i) => i.id)).toEqual([id]);
    const seenByC = await json<{ items: unknown[] }>(
      await api(c().app, 'GET', '/api/recipes', { cookie: c().cookie }),
    );
    expect(seenByC.items).toEqual([]);
  });

  it('writes by H1 members leave H2 rows byte-identical and touch only H1 rows', async () => {
    const cId = await createOk(c(), 'Receita de C');
    const rowsOf = async (hid: string) =>
      JSON.stringify(
        await t.query(`select to_jsonb(r) from recipe r where household_id = '${hid}' order by id`),
      );
    const cBefore = await rowsOf(hh.ids.h2);
    const all = async () =>
      JSON.stringify(await t.query('select to_jsonb(r) from recipe r order by id'));
    const allBefore = await all();

    const id = await createOk(a(), 'Receita da casa');
    const put = (who: Who, name: string, rev: number) =>
      api(who.app, 'PUT', `/api/recipes/${id}`, {
        cookie: who.cookie,
        body: { content: recipe(name), rev },
      });
    expect((await put(a(), 'Editada A', 1)).status).toBe(200);
    expect((await put(b(), 'Editada B', 2)).status).toBe(200);
    expect(
      (await api(a().app, 'DELETE', `/api/recipes/${id}`, { cookie: a().cookie })).status,
    ).toBe(204);
    expect(
      (await api(b().app, 'POST', `/api/recipes/${id}/restore`, { cookie: b().cookie })).status,
    ).toBe(200);

    expect(await rowsOf(hh.ids.h2)).toBe(cBefore);
    expect(await all()).not.toBe(allBefore);
    const foreign = await t.query(
      `select id from recipe where household_id <> '${hh.ids.h2}' and household_id <> '${hh.ids.h1}'`,
    );
    expect(foreign).toEqual([]);

    // C's writes against H1 change nothing.
    const h1Before = await rowsOf(hh.ids.h1);
    for (const [method, path, body] of [
      ['PUT', `/api/recipes/${id}`, { content: recipe('Roubada'), rev: 3 }],
      ['DELETE', `/api/recipes/${id}`, undefined],
      ['POST', `/api/recipes/${id}/restore`, undefined],
    ] as const) {
      expect((await api(c().app, method, path, { cookie: c().cookie, body })).status).toBe(404);
    }
    expect(await rowsOf(hh.ids.h1)).toBe(h1Before);
    expect(await rowsOf(hh.ids.h2)).toBe(cBefore);
    expect(cId).toBeTruthy();

    // B can edit A's recipe.
    const ok = await put(b(), 'Editada por B', 3);
    expect(ok.status).toBe(200);
  });

  it('C can use the same name as H1 (names are per household)', async () => {
    await createOk(a(), 'Mesmo nome');
    expect((await create(c(), recipe('Mesmo nome'))).status).toBe(201);
  });

  it('requires a session', async () => {
    const res = await api(hh.h.app, 'GET', '/api/recipes');
    expect(res.status).toBe(401);
  });
});

describe('allergens', () => {
  it('a free-text ingredient must declare allergens (missingContains)', async () => {
    const res = await create(
      a(),
      recipe('Molho', {
        ingredients: [{ key: 'molho', name: 'Molho misterioso', qty: 10, unit: 'g' }],
      }),
    );
    expect(res.status).toBe(400);
    const body = await json<{ issues: { code: string }[] }>(res);
    expect(body.issues.map((i) => i.code)).toContain('missingContains');
  });

  it.each([5, {}, 'x', null])(
    '400 INVALID_RECIPE (not 500) for contains = %j on a catalog name that cannot link',
    async (contains) => {
      const res = await create(
        a(),
        recipe('Massa de ovos', {
          ingredients: [{ key: 'massa', name: 'Massa cozida', qty: 2, unit: 'unit', contains }],
        }),
      );
      expect(res.status).toBe(400);
      expect((await json<{ code: string }>(res)).code).toBe('INVALID_RECIPE');
    },
  );

  it('derived contains follows the linked food', async () => {
    const res = await create(
      a(),
      recipe('Massa', {
        ingredients: [{ key: 'massa', name: 'Massa cozida', qty: 150, unit: 'g' }],
      }),
    );
    const { id } = await json<{ id: string }>(res);
    const got = await json<{ recipe: { derived: { contains: string[] } } }>(
      await api(a().app, 'GET', `/api/recipes/${id}`, { cookie: a().cookie }),
    );
    expect(got.recipe.derived.contains).toContain('gluten');
  });

  it('AC9: the catalog wins over an explicit "none" (contains: [])', async () => {
    const res = await create(
      a(),
      recipe('Massa sem alergénios?', {
        ingredients: [{ key: 'massa', name: 'Massa cozida', qty: 150, unit: 'g', contains: [] }],
      }),
    );
    expect(res.status).toBe(201);
    const { id } = await json<{ id: string }>(res);
    const got = await json<{ recipe: { derived: { contains: string[] } } }>(
      await api(a().app, 'GET', `/api/recipes/${id}`, { cookie: a().cookie }),
    );
    expect(got.recipe.derived.contains).toContain('gluten');
  });
});

describe('derived fields and Bimby', () => {
  it('round-trips a Bimby variant and lists hasBimby', async () => {
    const bimby = { steps: ['Programar 10 min.'], totalMinutes: 20, activeMinutes: 5 };
    const res = await create(a(), recipe('Com Bimby', { bimby }));
    expect(res.status).toBe(201);
    const { id } = await json<{ id: string }>(res);
    const got = await json<{ recipe: { content: { bimby: unknown } } }>(
      await api(a().app, 'GET', `/api/recipes/${id}`, { cookie: a().cookie }),
    );
    expect(got.recipe.content.bimby).toEqual(bimby);
    const list = await json<{ items: { hasBimby: boolean }[] }>(
      await api(a().app, 'GET', '/api/recipes', { cookie: a().cookie }),
    );
    expect(list.items.map((i) => i.hasBimby)).toEqual([true]);
  });

  it('reports coverage for mapped and free-text ingredients', async () => {
    const ingredients = [
      { key: 'arroz', name: 'Arroz cozido', qty: 200, unit: 'g' },
      { key: 'molho', name: 'Molho da casa', qty: 50, unit: 'g', contains: [] },
    ];
    const res = await create(a(), recipe('Mista', { ingredients }));
    expect(res.status).toBe(201);
    const { id } = await json<{ id: string }>(res);
    const got = await json<{ recipe: { derived: { coverage: unknown } } }>(
      await api(a().app, 'GET', `/api/recipes/${id}`, { cookie: a().cookie }),
    );
    expect(got.recipe.derived.coverage).toEqual({
      total: 2,
      mapped: 1,
      unmappedPaths: ['ingredients[1]'],
    });
  });

  it('fails closed: a stored foodId missing from the allergen map contains every allergen', async () => {
    const real = foodReference();
    const reference = () => ({ catalog: real.catalog, foods: new Map() as typeof real.foods });
    const t2 = await createTestDb();
    const h = await seedLinkedHouseholds(t2.db, { app: { recipeReference: reference } });
    const content = recipe('Orfa', {
      ingredients: [{ key: 'x', name: 'Algo', foodId: 'arroz-cozido', qty: 100, unit: 'g' }],
    });
    const [row] = await t2.query<{ id: string }>(
      `insert into recipe (household_id, content, name_key) values ('${h.ids.h1}', '${JSON.stringify(content)}'::jsonb, 'orfa') returning id`,
    );
    const res = await api(h.h.app, 'GET', `/api/recipes/${row?.id ?? ''}`, { cookie: h.cookies.a });
    const got = await json<{ recipe: { derived: { contains: string[] } } }>(res);
    expect(got.recipe.derived.contains).toEqual([...SENSITIVITIES]);
    await t2.close();
  });
});

describe('026f: details built by the form', () => {
  const detailed = () => ({
    ...emptyRecipeForm(),
    name: 'Prato com detalhes',
    servings: '2',
    lunch: false,
    dinner: false,
    totalMinutes: '30',
    activeMinutes: '10',
    effort: 'easy' as const,
    protein: 'none' as const,
    equipment: ['bimby' as const, 'oven' as const],
    tags: ['packable' as const, 'breakfast' as const],
    notes: 'Dá para levar.\nGuardar no frio.',
    sourceLabel: 'Caderno',
    sourceUrl: 'https://example.com/x',
    ingredients: [
      {
        key: 'i1',
        name: 'Arroz cozido',
        qty: '2',
        unit: 'unit' as const,
        choice: 'unset' as const,
        contains: [],
        gramsEach: '120',
      },
    ],
    steps: [{ id: 's1', text: 'Servir.' }],
  });
  const grams = () => ({
    key: 'i1',
    name: 'Arroz cozido',
    qty: '200',
    unit: 'g' as const,
    choice: 'unset' as const,
    contains: [],
    gramsEach: '',
  });
  const readRecipe = async (id: string) =>
    (
      await json<{ recipe: { rev: number; content: Parameters<typeof fromRecipeContent>[0] } }>(
        await api(a().app, 'GET', `/api/recipes/${id}`, { cookie: a().cookie }),
      )
    ).recipe;

  it('stores exactly what the form sent: breakfast without meals, equipment, tags, notes, source, weight', async () => {
    const { content, issues } = toRecipeContent(detailed());
    expect(issues).toEqual([]);
    const res = await create(a(), content);
    expect(res.status).toBe(201);
    const { id } = await json<{ id: string }>(res);
    const stored = await readRecipe(id);
    // foodId is the only server-derived field (the name resolves to a catalogue food)
    const { foodId, ...rest } = stored.content.ingredients[0] ?? {};
    expect(foodId).toBeDefined();
    expect({ ...stored.content, ingredients: [rest] }).toEqual(content);
    expect(stored.content).toMatchObject({ meals: [], equipment: ['oven', 'bimby'] });
  });

  it('a linked row switched to "un." with no weight is 400 notConvertible at its unit path', async () => {
    const { id } = await json<{ id: string }>(
      await create(a(), toRecipeContent({ ...detailed(), ingredients: [grams()] }).content),
    );
    const before = await readRecipe(id);
    const form = fromRecipeContent(before.content);
    const [first] = form.ingredients;
    if (!first) throw new Error('no row');
    expect(first.foodId).toBeDefined();
    const built = toRecipeContent({
      ...form,
      ingredients: [{ ...first, unit: 'unit', qty: '2', gramsEach: '' }],
    });
    const res = await api(a().app, 'PUT', `/api/recipes/${id}`, {
      cookie: a().cookie,
      body: { content: built.content, rev: before.rev },
    });
    expect(res.status).toBe(400);
    const body = await json<{ issues: { code: string; path: string }[] }>(res);
    expect(body.issues).toContainEqual({ code: 'notConvertible', path: 'ingredients[0].unit' });
  });

  it('an edit through fromRecipeContent/toRecipeContent leaves the content unchanged', async () => {
    const { id } = await json<{ id: string }>(
      await create(a(), toRecipeContent(detailed()).content),
    );
    const before = await readRecipe(id);
    const built = toRecipeContent(fromRecipeContent(before.content));
    expect(built.issues).toEqual([]);
    const res = await api(a().app, 'PUT', `/api/recipes/${id}`, {
      cookie: a().cookie,
      body: { content: built.content, rev: before.rev },
    });
    expect(res.status).toBe(200);
    expect((await readRecipe(id)).content).toEqual(before.content);
  });
});

describe('026g: Bimby version built by the form', () => {
  const base = () => ({
    ...emptyRecipeForm(),
    name: 'Prato com Bimby',
    servings: '2',
    totalMinutes: '30',
    activeMinutes: '10',
    effort: 'easy' as const,
    protein: 'none' as const,
    ingredients: [
      {
        key: 'i1',
        name: 'Arroz cozido',
        qty: '200',
        unit: 'g' as const,
        choice: 'unset' as const,
        contains: [],
        gramsEach: '',
      },
    ],
    steps: [{ id: 's1', text: 'Servir.' }],
  });
  const readRecipe = async (id: string) =>
    (
      await json<{ recipe: { rev: number; content: Parameters<typeof fromRecipeContent>[0] } }>(
        await api(a().app, 'GET', `/api/recipes/${id}`, { cookie: a().cookie }),
      )
    ).recipe;

  it('stores the Bimby steps in the form order, then removes the variant when switched off', async () => {
    const on = {
      ...base(),
      bimbyOn: true,
      bimbyTotal: '25',
      bimbyActive: '5',
      bimbySteps: [
        { id: 'b1', text: 'Cozer.' },
        { id: 'b2', text: 'Picar.' },
      ],
    };
    const { content, issues } = toRecipeContent(on);
    expect(issues).toEqual([]);
    const { id } = await json<{ id: string }>(await create(a(), content));
    const before = await readRecipe(id);
    expect(before.content.bimby).toEqual({
      steps: ['Cozer.', 'Picar.'],
      totalMinutes: 25,
      activeMinutes: 5,
    });
    const off = toRecipeContent({ ...fromRecipeContent(before.content), bimbyOn: false });
    expect('bimby' in off.content).toBe(false);
    const res = await api(a().app, 'PUT', `/api/recipes/${id}`, {
      cookie: a().cookie,
      body: { content: off.content, rev: before.rev },
    });
    expect(res.status).toBe(200);
    expect((await readRecipe(id)).content.bimby).toBeUndefined();
  });

  it('active over total is 400 at bimby.activeMinutes, the path the form maps', async () => {
    const { content } = toRecipeContent({
      ...base(),
      bimbyOn: true,
      bimbyTotal: '5',
      bimbyActive: '9',
      bimbySteps: [{ id: 'b1', text: 'Cozer.' }],
    });
    const res = await create(a(), content);
    expect(res.status).toBe(400);
    const body = await json<{ issues: { code: string; path: string }[] }>(res);
    expect(body.issues).toContainEqual(
      expect.objectContaining({ code: 'activeOverTotal', path: 'bimby.activeMinutes' }),
    );
  });
});
