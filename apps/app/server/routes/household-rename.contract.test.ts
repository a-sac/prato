/** `PATCH /api/household` (spec 012b AC8, AC9 and the privacy ACs). H1 = A (owner) + B, H2 = C. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { scopedDb } from '../db/scoped.ts';
import { createTestDb, type TestDb } from '../db/test/pglite.ts';
import { scopeForPerson } from '../db/test/scope.ts';
import { api, seedLinkedHouseholds, type Household } from '../http/test/api.ts';

let t: TestDb;
let hh: Household;

beforeEach(async () => {
  t = await createTestDb();
  hh = await seedLinkedHouseholds(t.db);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await t.close();
});

type Who = 'a' | 'b' | 'c';
const appOf = (who: Who) => (who === 'c' ? hh.hc.app : hh.h.app);

function rename(
  who: Who,
  body: unknown,
  extra: { query?: string; headers?: Record<string, string> } = {},
) {
  return api(appOf(who), 'PATCH', `/api/household${extra.query ?? ''}`, {
    cookie: hh.cookies[who],
    ...(body === undefined ? {} : { body }),
    ...(extra.headers ? { headers: extra.headers } : {}),
  });
}

async function snapshot(): Promise<string> {
  const rows = await t.query(
    `select 'h' as k, to_jsonb(h) as r from household h
     union all select 'p', to_jsonb(p) from person p
     union all select 'n', to_jsonb(n) from nutrition_profile n
     order by 1, 2`,
  );
  return JSON.stringify(rows);
}

/** Every row except the given household's. */
async function othersThan(householdId: string): Promise<string> {
  const rows = await t.query(
    `select 'h' as k, to_jsonb(h) as r from household h where id <> '${householdId}'
     union all select 'p', to_jsonb(p) from person p
     union all select 'n', to_jsonb(n) from nutrition_profile n
     order by 1, 2`,
  );
  return JSON.stringify(rows);
}

const nameOf = async (id: string) =>
  (await t.query<{ name: string | null }>(`select name from household where id = '${id}'`))[0]
    ?.name;

describe('AC8 PATCH /api/household', () => {
  it.each([
    { name: 'Nova' },
    { name: null },
    {},
    { name: 42 },
    { name: 'x'.repeat(200) },
    [],
    undefined,
  ])('the partner gets 403 FORBIDDEN_ROLE for %j and nothing changes', async (body) => {
    const before = await snapshot();
    const res = await rename('b', body);
    expect(res.status).toBe(403);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ code: 'FORBIDDEN_ROLE' });
    expect(await snapshot()).toBe(before);
  });

  it('renameHousehold refuses a partner without any SQL', async () => {
    const sdb = scopedDb(t.db, await scopeForPerson(t.db, hh.ids.personB));
    const spies = (['select', 'update', 'insert', 'execute', 'transaction'] as const).map((m) =>
      vi.spyOn(t.db, m),
    );
    expect(await sdb.renameHousehold('Nova')).toEqual({ ok: false, code: 'FORBIDDEN_ROLE' });
    for (const s of spies) expect(s).not.toHaveBeenCalled();
  });

  it.each([
    {},
    { other: 'Nova' },
    { name: 42 },
    { name: ['Casa'] },
    { name: 'x'.repeat(81) },
    { name: 'Casa‮' },
    [],
    'Nova',
    null,
  ])('the owner gets 400 INVALID_HOUSEHOLD_NAME for %j and nothing changes', async (body) => {
    const before = await snapshot();
    const res = await rename('a', body);
    expect(res.status).toBe(400);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ code: 'INVALID_HOUSEHOLD_NAME' });
    expect(await snapshot()).toBe(before);
  });

  it.each([
    ['  Nova casa  ', 'Nova casa'],
    ['x'.repeat(80), 'x'.repeat(80)],
    ['   ', null],
    [null, null],
  ])('the owner renames to %j and gets %j', async (name, expected) => {
    const before = await othersThan(hh.ids.h1);
    const res = await rename('a', { name });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ household: { id: hh.ids.h1, name: expected } });
    expect(await nameOf(hh.ids.h1)).toBe(expected);
    expect(await othersThan(hh.ids.h1)).toBe(before);
    const get = await api(hh.h.app, 'GET', '/api/household', { cookie: hh.cookies.b });
    expect(((await get.json()) as { household: unknown }).household).toEqual({
      id: hh.ids.h1,
      name: expected,
    });
  });

  it('C renames only H2', async () => {
    const before = await othersThan(hh.ids.h2);
    const res = await rename('c', { name: 'Casa C' });
    expect(await res.json()).toEqual({ household: { id: hh.ids.h2, name: 'Casa C' } });
    expect(await othersThan(hh.ids.h2)).toBe(before);
  });

  it('a cross-origin rename gets 403 and changes nothing', async () => {
    const before = await snapshot();
    const res = await api(hh.h.app, 'PATCH', '/api/household', {
      cookie: hh.cookies.a,
      origin: 'https://evil.example',
      body: { name: 'Nova' },
    });
    expect(res.status).toBe(403);
    expect(await snapshot()).toBe(before);
  });
});

describe('privacy', () => {
  it('forged ids in body, query or header give a byte-identical response', async () => {
    const body = { name: 'Nova' };
    const plain = await rename('a', body);
    const expected = { status: plain.status, text: await plain.text() };
    const h2Before = await nameOf(hh.ids.h2);
    for (const target of [hh.ids.personC, hh.ids.h2]) {
      for (const f of [
        { body: { ...body, personId: target, householdId: target }, extra: {} },
        { body, extra: { query: `?personId=${target}&householdId=${target}` } },
        { body, extra: { headers: { 'x-person-id': target, 'x-household-id': target } } },
      ]) {
        const res = await rename('a', f.body, f.extra);
        expect({ status: res.status, text: await res.text() }).toEqual(expected);
      }
    }
    expect(await nameOf(hh.ids.h2)).toBe(h2Before);
  });

  it("B's forged rename attempt changes nothing", async () => {
    const before = await snapshot();
    const res = await rename(
      'b',
      { name: 'Nova', householdId: hh.ids.h2 },
      {
        headers: { 'x-person-id': hh.ids.personA },
      },
    );
    expect(res.status).toBe(403);
    expect(await snapshot()).toBe(before);
  });
});
