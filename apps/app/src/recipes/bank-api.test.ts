import { describe, expect, it, vi } from 'vitest';
import { B_AVEIA, B_SOPA, bankSummaryOf } from '@/test/fake-recipe-bank';
import bankA from '../../../../content/recipes/bank-a.json';
import bankB from '../../../../content/recipes/bank-b.json';
import bankC from '../../../../content/recipes/bank-c.json';
import { RecipesLoadError, RecipesParseError, parseContent } from './api';
import { createRecipeBankApi, parseBankDetail, parseBankList } from './bank-api';

const json = (status: number, body: unknown) =>
  Promise.resolve(new Response(JSON.stringify(body), { status }));
const wire = (d: typeof B_SOPA) => ({
  recipe: {
    id: d.id,
    content: structuredClone(d.content),
    derived: { contains: d.derived.contains, coverage: 1 },
    addedId: d.addedId,
  },
});

describe('parseBankList', () => {
  it('keeps documented keys only', () => {
    expect(parseBankList({ items: [{ ...bankSummaryOf(B_SOPA), extra: 1 }] })).toEqual([
      bankSummaryOf(B_SOPA),
    ]);
  });
  it.each([
    [{ items: [{ ...bankSummaryOf(B_SOPA), effort: 'hard' }] }],
    [{ items: [{ ...bankSummaryOf(B_SOPA), tags: ['nope'] }] }],
    [{ items: [{ ...bankSummaryOf(B_SOPA), contains: ['kryptonite'] }] }],
    [{ items: [{ ...bankSummaryOf(B_SOPA), meals: ['brunch'] }] }],
    [{ items: [{ ...bankSummaryOf(B_SOPA), addedId: 3 }] }],
    [{ items: [{ ...bankSummaryOf(B_SOPA), hasBimby: 'sim' }] }],
    [{ items: 'x' }],
    [null],
  ])('throws on malformed %#', (body) => {
    expect(() => parseBankList(body)).toThrow(RecipesParseError);
  });
});

describe('parseBankDetail', () => {
  it('parses the shape and drops coverage', () => {
    expect(parseBankDetail(wire(B_AVEIA))).toEqual(B_AVEIA);
  });
  it('keeps a household copy id', () => {
    expect(parseBankDetail(wire({ ...B_SOPA, addedId: 'r-1' })).addedId).toBe('r-1');
  });
  it('fails closed on an unknown sensitivity or equipment', () => {
    const w = wire(B_SOPA);
    w.recipe.derived.contains = ['kryptonite'] as never;
    expect(() => parseBankDetail(w)).toThrow(RecipesParseError);
    const w2 = wire(B_SOPA);
    (w2.recipe.content as unknown as { equipment: string[] }).equipment = ['toaster'];
    expect(() => parseBankDetail(w2)).toThrow(RecipesParseError);
  });
});

describe('createRecipeBankApi', () => {
  it('lists, gets, and answers null on 404', async () => {
    const f = vi
      .fn()
      .mockImplementationOnce(() => json(200, { items: [bankSummaryOf(B_SOPA)] }))
      .mockImplementationOnce(() => json(200, wire(B_SOPA)))
      .mockImplementationOnce(() => json(404, { code: 'BANK_RECIPE_NOT_FOUND' }));
    const api = createRecipeBankApi(f);
    expect(await api.list()).toEqual([bankSummaryOf(B_SOPA)]);
    expect((await api.get('sopa-de-teste'))?.id).toBe('sopa-de-teste');
    expect(await api.get('x y')).toBeNull();
    expect(f.mock.calls[2]?.[0]).toBe('/api/recipe-bank/x%20y');
  });

  it('throws a load error on a network failure or a non-200', async () => {
    const down = createRecipeBankApi(() => Promise.reject(new Error('down')));
    await expect(down.list()).rejects.toMatchObject({ status: 0 });
    const bad = createRecipeBankApi(() => json(500, {}));
    await expect(bad.get('a')).rejects.toBeInstanceOf(RecipesLoadError);
  });

  it('adds with exactly { fromBank } and maps results', async () => {
    const f = vi
      .fn()
      .mockImplementationOnce(() => json(201, { id: 'r-9', rev: 1 }))
      .mockImplementationOnce(() =>
        json(409, { code: 'RECIPE_ALREADY_ADDED', id: 'r-9', msg: 'x' }),
      )
      .mockImplementationOnce(() => Promise.reject(new Error('down')));
    const api = createRecipeBankApi(f);
    expect(await api.add('a')).toEqual({ ok: true, id: 'r-9' });
    expect(JSON.parse((f.mock.calls[0]?.[1] as RequestInit).body as string)).toEqual({
      fromBank: 'a',
    });
    expect(await api.add('a')).toEqual({
      ok: false,
      error: { status: 409, code: 'RECIPE_ALREADY_ADDED', id: 'r-9' },
    });
    expect(await api.add('a')).toEqual({ ok: false, error: 'network' });
  });
});

describe('the committed bank', () => {
  it('passes the strict content parser entry by entry (no vocabulary drift)', () => {
    for (const e of [...bankA, ...bankB, ...bankC]) {
      expect(() => parseContent(e.content), e.id).not.toThrow();
    }
  });
});
