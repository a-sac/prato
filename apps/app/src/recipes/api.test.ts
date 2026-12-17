import { describe, expect, it, vi } from 'vitest';
import { R_FEIJOADA, R_SOPA, summaryOf } from '@/test/fake-recipes';
import {
  RecipesLoadError,
  RecipesParseError,
  createRecipesApi,
  parseRecipeDetail,
  parseRecipeList,
} from './api';

const wire = (r: typeof R_FEIJOADA) => ({
  recipe: {
    id: r.id,
    rev: r.rev,
    origin: r.origin,
    archived: r.archived,
    content: r.content,
    derived: { contains: r.derived.contains, coverage: 0.5 },
  },
});

describe('parseRecipeList (AC14)', () => {
  it('keeps documented keys only', () => {
    const out = parseRecipeList({ items: [{ ...summaryOf(R_SOPA), secret: 'x' }] });
    expect(out).toEqual([summaryOf(R_SOPA)]);
  });

  it.each([
    [{ items: [{ ...summaryOf(R_SOPA), effort: 'hard' }] }],
    [{ items: [{ ...summaryOf(R_SOPA), tags: ['nope'] }] }],
    [{ items: [{ ...summaryOf(R_SOPA), hasBimby: 'yes' }] }],
    [{ items: [{ ...summaryOf(R_SOPA), name: undefined }] }],
    [{ items: 'x' }],
    [null],
  ])('throws on malformed %#', (body) => {
    expect(() => parseRecipeList(body)).toThrow(RecipesParseError);
  });
});

describe('parseRecipeDetail (AC14)', () => {
  it('parses the full shape and drops coverage', () => {
    expect(parseRecipeDetail(wire(R_FEIJOADA))).toEqual(R_FEIJOADA);
  });

  it('fails closed on an unknown sensitivity', () => {
    const w = wire(R_FEIJOADA);
    w.recipe.derived.contains = ['gluten', 'kryptonite'] as never;
    expect(() => parseRecipeDetail(w)).toThrow(RecipesParseError);
  });

  it('throws on unknown equipment, unit, protein, missing field or wrong type', () => {
    const bad = (patch: Record<string, unknown>) => {
      const w = wire(R_FEIJOADA);
      Object.assign(w.recipe.content, patch);
      return () => parseRecipeDetail(w);
    };
    expect(bad({ equipment: ['toaster'] })).toThrow(RecipesParseError);
    expect(bad({ protein: 'tofu' })).toThrow(RecipesParseError);
    expect(bad({ ingredients: [{ key: 'k', name: 'n', qty: 1, unit: 'cup' }] })).toThrow(
      RecipesParseError,
    );
    expect(bad({ servings: '2' })).toThrow(RecipesParseError);
    expect(bad({ steps: undefined })).toThrow(RecipesParseError);
    expect(bad({ ingredients: [{ key: 'k', name: 'n', qty: -1, unit: 'g' }] })).toThrow(
      RecipesParseError,
    );
  });
});

describe('createRecipesApi', () => {
  const json = (body: unknown, status = 200) =>
    Promise.resolve(new Response(JSON.stringify(body), { status }));

  it('maps 404 to null, other failures to RecipesLoadError', async () => {
    const f = vi.fn<(u: string) => Promise<Response>>();
    const api = createRecipesApi(f);
    f.mockReturnValueOnce(json({ code: 'RECIPE_NOT_FOUND' }, 404));
    expect(await api.get('x')).toBeNull();
    f.mockReturnValueOnce(json({}, 503));
    await expect(api.list()).rejects.toMatchObject({ status: 503 });
    f.mockRejectedValueOnce(new Error('offline'));
    await expect(api.list()).rejects.toEqual(new RecipesLoadError(0));
    f.mockReturnValueOnce(Promise.resolve(new Response('not json', { status: 200 })));
    await expect(api.list()).rejects.toBeInstanceOf(RecipesParseError);
  });

  it('requests only the recipes endpoints, with no person id', async () => {
    const f = vi.fn<(u: string) => Promise<Response>>(() => json({ items: [] }));
    await createRecipesApi(f).list();
    f.mockReturnValueOnce(json(wire(R_SOPA)));
    await createRecipesApi(f).get('r-002');
    expect(f.mock.calls.map((c) => c[0])).toEqual(['/api/recipes', '/api/recipes/r-002']);
  });
});

describe('create (026c)', () => {
  const content = { v: 1, name: 'Teste' };
  const reply = (status: number, body: unknown) =>
    vi.fn(() => Promise.resolve(new Response(JSON.stringify(body), { status })));

  it('POSTs exactly { content } and parses 201', async () => {
    const fetchImpl = reply(201, { id: 'r-9', rev: 1, extra: 'x' });
    const res = await createRecipesApi(fetchImpl).create(content);
    expect(res).toEqual({ ok: true, id: 'r-9', rev: 1 });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/recipes');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({ content });
  });

  it('keeps well-formed issues and drops malformed ones', async () => {
    const good = [{ code: 'noMeal', path: 'meals', params: { max: 2 } }];
    const ok = await createRecipesApi(
      reply(400, { code: 'INVALID_RECIPE', issues: good, message: 'server text' }),
    ).create(content);
    expect(ok).toEqual({ ok: false, error: { status: 400, code: 'INVALID_RECIPE', issues: good } });
    for (const bad of [
      [{ code: 'nope', path: 'x' }],
      [{ code: 'noMeal', path: 3 }],
      [{ code: 'noMeal', path: 'meals', params: { max: 'a' } }],
      'x',
    ]) {
      const res = await createRecipesApi(
        reply(400, { code: 'INVALID_RECIPE', issues: bad }),
      ).create(content);
      expect(res).toEqual({
        ok: false,
        error: { status: 400, code: 'INVALID_RECIPE', issues: undefined },
      });
    }
  });

  it('reports network failures, malformed 201 and non-JSON errors without throwing', async () => {
    expect(await createRecipesApi(() => Promise.reject(new Error('x'))).create(content)).toEqual({
      ok: false,
      error: 'network',
    });
    expect(await createRecipesApi(reply(201, { id: 3 })).create(content)).toEqual({
      ok: false,
      error: { status: 201 },
    });
    const html = vi.fn(() => Promise.resolve(new Response('<html>', { status: 502 })));
    expect(await createRecipesApi(html).create(content)).toEqual({
      ok: false,
      error: { status: 502, code: undefined, issues: undefined },
    });
  });
});

describe('update (026e)', () => {
  const content = { v: 1, name: 'X' };
  const reply = (status: number, body: unknown) =>
    vi.fn(() => Promise.resolve(new Response(JSON.stringify(body), { status })));

  it('PUTs exactly { content, rev } to the encoded id and parses 200', async () => {
    const fetchImpl = reply(200, { rev: 4, extra: 'x' });
    const res = await createRecipesApi(fetchImpl).update('r/1 x', content, 3);
    expect(res).toEqual({ ok: true, rev: 4 });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/recipes/r%2F1%20x');
    expect(init.method).toBe('PUT');
    expect(JSON.parse(init.body as string)).toEqual({ content, rev: 3 });
  });

  it('maps a 200 without a numeric rev, network failures and error codes', async () => {
    expect(await createRecipesApi(reply(200, {})).update('r', content, 1)).toEqual({
      ok: false,
      error: { status: 200 },
    });
    expect(
      await createRecipesApi(() => Promise.reject(new Error('x'))).update('r', content, 1),
    ).toEqual({ ok: false, error: 'network' });
    for (const [status, code] of [
      [409, 'RECIPE_STALE'],
      [409, 'RECIPE_ARCHIVED'],
      [404, undefined],
    ] as const) {
      const res = await createRecipesApi(reply(status, code ? { code } : {})).update(
        'r',
        content,
        1,
      );
      expect(res).toEqual({ ok: false, error: { status, code, issues: undefined } });
    }
  });
});

describe('archive and restore (026d)', () => {
  const reply = (status: number, body?: unknown) =>
    vi.fn(() =>
      Promise.resolve(new Response(body === undefined ? null : JSON.stringify(body), { status })),
    );
  const call = (f: ReturnType<typeof reply>) => f.mock.calls[0] as unknown as [string, RequestInit];

  it('archive sends DELETE to the encoded id with no body', async () => {
    const f = reply(204);
    expect(await createRecipesApi(f).archive('r/1 x')).toEqual({ ok: true });
    const [url, init] = call(f);
    expect(url).toBe('/api/recipes/r%2F1%20x');
    expect(init.method).toBe('DELETE');
    expect(init.credentials).toBe('same-origin');
    expect(init.body).toBeUndefined();
  });

  it('archive maps errors', async () => {
    expect(await createRecipesApi(reply(404, {})).archive('r')).toEqual({
      ok: false,
      error: { status: 404, code: undefined, issues: undefined },
    });
    expect(await createRecipesApi(reply(500)).archive('r')).toMatchObject({ ok: false });
    expect(await createRecipesApi(() => Promise.reject(new Error('x'))).archive('r')).toEqual({
      ok: false,
      error: 'network',
    });
  });

  it('restore POSTs to .../restore with no body and parses 200 { rev }', async () => {
    const f = reply(200, { rev: 7, extra: 1 });
    expect(await createRecipesApi(f).restore('r/1')).toEqual({ ok: true, rev: 7 });
    const [url, init] = call(f);
    expect(url).toBe('/api/recipes/r%2F1/restore');
    expect(init.method).toBe('POST');
    expect(init.credentials).toBe('same-origin');
    expect(init.body).toBeUndefined();
  });

  it('restore maps a 200 without numeric rev, 409 codes, 404 and network', async () => {
    expect(await createRecipesApi(reply(200, { rev: 'x' })).restore('r')).toEqual({
      ok: false,
      error: { status: 200 },
    });
    expect(await createRecipesApi(reply(409, { code: 'RECIPE_NAME_TAKEN' })).restore('r')).toEqual({
      ok: false,
      error: { status: 409, code: 'RECIPE_NAME_TAKEN', issues: undefined },
    });
    expect(await createRecipesApi(reply(404, {})).restore('r')).toMatchObject({ ok: false });
    expect(await createRecipesApi(() => Promise.reject(new Error('x'))).restore('r')).toEqual({
      ok: false,
      error: 'network',
    });
  });
});
