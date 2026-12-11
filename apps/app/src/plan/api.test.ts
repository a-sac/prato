import { describe, expect, it, vi } from 'vitest';
import { syntheticContent, syntheticVersion } from '@/test/fake-plan';
import { PlanLoadError, PlanParseError, createPlanApi, parsePlanState } from './api';

const body = (over: Record<string, unknown> = {}) => ({
  today: '2026-12-05',
  active: null,
  draft: syntheticVersion(),
  ...over,
});

describe('parsePlanState', () => {
  it('accepts an active version, a draft, or neither', () => {
    expect(parsePlanState(body({ active: syntheticVersion({ version: 2 }) })).active?.version).toBe(
      2,
    );
    expect(parsePlanState(body({ draft: null }))).toMatchObject({ active: null, draft: null });
  });

  it('keeps value-level issues for the review screen to show', () => {
    const content = syntheticContent({
      rules: [
        { kind: 'note', id: 'r1', text: 'a' },
        { kind: 'note', id: 'r1', text: 'b' },
      ],
    });
    expect(() => parsePlanState(body({ draft: syntheticVersion({ content }) }))).not.toThrow();
  });

  it.each([
    ['not an object', null],
    ['missing today', { active: null, draft: null }],
    ['bad source', body({ draft: { ...syntheticVersion(), source: 'x' } })],
    ['bad version', body({ draft: { ...syntheticVersion(), version: '1' } })],
    ['badShape content', body({ draft: { ...syntheticVersion(), content: { groups: 1 } } })],
    [
      'unknownKey content',
      body({ draft: { ...syntheticVersion(), content: { ...syntheticContent(), personId: 'p' } } }),
    ],
  ])('fails closed on %s', (_n, value) => {
    expect(() => parsePlanState(value)).toThrow(PlanParseError);
  });
});

describe('createPlanApi.get', () => {
  const res = (status: number, json?: unknown) =>
    new Response(json === undefined ? 'oops' : JSON.stringify(json), { status });

  it('reads the plan', async () => {
    const fetchImpl = vi.fn(() => Promise.resolve(res(200, body())));
    const state = await createPlanApi(fetchImpl).get();
    expect(state.draft?.version).toBe(1);
    expect(fetchImpl).toHaveBeenCalledWith(
      '/api/me/plan',
      expect.objectContaining({ method: 'GET' }),
    );
  });

  it('throws a status-only error for non-200 and network failures', async () => {
    await expect(
      createPlanApi(() => Promise.resolve(res(401, { code: 'X' }))).get(),
    ).rejects.toMatchObject({
      status: 401,
    });
    await expect(
      createPlanApi(() => Promise.reject(new Error('down'))).get(),
    ).rejects.toBeInstanceOf(PlanLoadError);
  });

  it('throws on an unparsable body', async () => {
    await expect(createPlanApi(() => Promise.resolve(res(200))).get()).rejects.toBeInstanceOf(
      PlanParseError,
    );
  });
});

describe('createPlanApi.activate and discard (023d)', () => {
  const res = (status: number, json?: unknown) =>
    new Response(json === undefined ? null : JSON.stringify(json), { status });
  const input = { version: 3, rev: '2026-12-01T10:00:00.000Z', effectiveFrom: '2026-12-05' };

  it('posts the exact body and treats 200 (activate) and 204 (discard) as ok', async () => {
    const fetchImpl = vi.fn(() => Promise.resolve(res(200, { active: {} })));
    await expect(createPlanApi(fetchImpl).activate(input)).resolves.toEqual({ ok: true });
    expect(fetchImpl).toHaveBeenCalledWith(
      '/api/me/plan/draft/activate',
      expect.objectContaining({ method: 'POST', body: JSON.stringify(input) }),
    );
    const d = vi.fn(() => Promise.resolve(res(204)));
    await expect(createPlanApi(d).discard({ version: 3, rev: input.rev })).resolves.toEqual({
      ok: true,
    });
    expect(d).toHaveBeenCalledWith(
      '/api/me/plan/draft/discard',
      expect.objectContaining({ body: JSON.stringify({ version: 3, rev: input.rev }) }),
    );
  });

  it.each([
    [401, { code: 'X' }, { kind: 'unauthorized' }],
    [404, { code: 'PLAN_DRAFT_NOT_FOUND' }, { kind: 'notFound' }],
    [409, { code: 'PLAN_DRAFT_CHANGED' }, { kind: 'changed' }],
    [400, { code: 'PLAN_DATE_INVALID' }, { kind: 'dateInvalid' }],
    [400, { code: 'PLAN_INVALID', issues: [] }, { kind: 'invalid' }],
    [
      400,
      { code: 'PLAN_DATE_BEFORE_ACTIVE', activeFrom: '2026-11-01' },
      { kind: 'beforeActive', activeFrom: '2026-11-01' },
    ],
    [
      400,
      { code: 'PLAN_DATE_BEFORE_ACTIVE', activeFrom: '<b>x</b>' },
      { kind: 'beforeActive', activeFrom: null },
    ],
    [400, { code: 'INVALID_BODY' }, { kind: 'other' }],
    [500, undefined, { kind: 'other' }],
  ])('classifies %s %j', async (status, json, failure) => {
    const api = createPlanApi(() => Promise.resolve(res(status, json)));
    await expect(api.activate(input)).resolves.toEqual({ ok: false, failure });
  });

  it('reports a network failure without throwing', async () => {
    const api = createPlanApi(() => Promise.reject(new Error('down')));
    await expect(api.discard({ version: 1, rev: 'r' })).resolves.toEqual({
      ok: false,
      failure: { kind: 'network' },
    });
  });
});
