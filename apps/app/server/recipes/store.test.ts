/**
 * Spec 035a1 AC3: the recipe store shared by `POST /api/recipes` (026a) and the `recipes` MCP tool
 * (035a2). Synthetic names only; H1 = A, B; H2 = C.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mcpScopeResolver, scopedDb } from '../db/scoped.ts';
import { seedAuthUser, seedHouseholds, type SeededHouseholds } from '../db/test/fixtures.ts';
import { createTestDb, type TestDb } from '../db/test/pglite.ts';
import { scopeForPerson } from '../db/test/scope.ts';
import { foodReference } from '../foods/catalog.ts';
import { insertRecipe, prepareRecipe, RECIPE_LIMIT } from './store.ts';

let t: TestDb;
let ids: SeededHouseholds;

beforeEach(async () => {
  t = await createTestDb();
  ids = await seedHouseholds(t.db);
});
afterEach(async () => {
  await t.close();
});

const sdbOf = async (personId: string) => scopedDb(t.db, await scopeForPerson(t.db, personId));

function recipe(name: string, over: Record<string, unknown> = {}) {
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

const prepared = (input: unknown) => {
  const p = prepareRecipe(input, foodReference());
  if (!p.ok) throw new Error('prepare failed');
  return p;
};

describe('prepareRecipe', () => {
  it('normalises text, links foods and keys the name', () => {
    const p = prepareRecipe(recipe('  Arroz  Simples\r\n'), foodReference());
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    expect(p.content.name).toBe('Arroz  Simples');
    expect(p.content.ingredients[0]?.foodId).toBe('arroz-cozido');
    expect(p.nameKey).toBe('arroz simples');
  });

  it('returns the validator issues (codes and paths only)', () => {
    const p = prepareRecipe(recipe('X', { servings: 0 }), foodReference());
    expect(p).toEqual({
      ok: false,
      issues: [{ code: 'outOfBounds', path: 'servings', params: { min: 1, max: 50 } }],
    });
  });
});

describe('insertRecipe', () => {
  it('inserts with the given origin', async () => {
    const a = await sdbOf(ids.personA);
    const r = await insertRecipe(a, prepared(recipe('Arroz um')), 'claude');
    expect(r).toEqual({ ok: true, value: { id: expect.any(String) as string, rev: 1 } });
    expect(await t.query('select household_id, name_key, origin from recipe')).toEqual([
      { household_id: ids.h1, name_key: 'arroz um', origin: 'claude' },
    ]);
  });

  it('runs on the narrowed MCP capability', async () => {
    const userId = await seedAuthUser(t.db, 'a@example.test', 'Pessoa A');
    await t.query(`update person set user_id = '${userId}' where id = '${ids.personA}'`);
    const mcp = await mcpScopeResolver(t.db)(userId);
    if (!mcp) throw new Error('no scope');
    expect((await insertRecipe(mcp, prepared(recipe('Arroz mcp')), 'claude')).ok).toBe(true);
  });

  it('nameTaken for the same normalised name in the household, not in another', async () => {
    const a = await sdbOf(ids.personA);
    const b = await sdbOf(ids.personB);
    const c = await sdbOf(ids.personC);
    await insertRecipe(a, prepared(recipe('Arroz dois')), 'own');
    expect(await insertRecipe(b, prepared(recipe('ARROZ DOIS')), 'claude')).toEqual({
      ok: false,
      error: 'nameTaken',
    });
    expect((await insertRecipe(c, prepared(recipe('Arroz dois')), 'own')).ok).toBe(true);
  });

  it(`limit at ${String(RECIPE_LIMIT)} unarchived recipes`, async () => {
    expect(RECIPE_LIMIT).toBe(800);
    await t.query(
      `insert into recipe (household_id, content, name_key)
       select '${ids.h1}', '{}'::jsonb, 'r' || g from generate_series(1, ${String(RECIPE_LIMIT)}) g`,
    );
    const a = await sdbOf(ids.personA);
    expect(await insertRecipe(a, prepared(recipe('Mais uma')), 'own')).toEqual({
      ok: false,
      error: 'limit',
    });
    const c = await sdbOf(ids.personC);
    expect((await insertRecipe(c, prepared(recipe('Mais uma')), 'own')).ok).toBe(true);
  });

  it('two parallel inserts with the same name: one ok, one nameTaken', async () => {
    const a = await sdbOf(ids.personA);
    const b = await sdbOf(ids.personB);
    const results = await Promise.all([
      insertRecipe(a, prepared(recipe('Arroz paralelo')), 'own'),
      insertRecipe(b, prepared(recipe('arroz paralelo')), 'claude'),
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok)).toEqual([{ ok: false, error: 'nameTaken' }]);
    expect(await t.query('select count(*)::int as n from recipe')).toEqual([{ n: 1 }]);
  });
});
