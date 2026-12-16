import { describe, expect, it } from 'vitest';
import {
  BodyLoadError,
  createBodyApi,
  parseEntries,
  parseEntryOrNull,
  parseEstimateView,
  parseProfile,
  parseTargets,
} from './api';

const reply = (status: number, body: unknown) => () =>
  Promise.resolve(new Response(JSON.stringify(body), { status }));

describe('body api parsers', () => {
  it('parses entries and rejects malformed ones', () => {
    expect(
      parseEntries({
        entries: [{ date: '2026-12-01', weightKg: 80, bodyFatPct: null, waistCm: null }],
      }),
    ).toHaveLength(1);
    expect(() => parseEntries({ entries: [{ date: 'x', weightKg: 80 }] })).toThrow(BodyLoadError);
    expect(() => parseEntries({})).toThrow(BodyLoadError);
  });

  it('parses a null profile and rejects an unknown sex', () => {
    expect(parseProfile({ profile: null })).toBeNull();
    expect(() =>
      parseProfile({
        profile: {
          sex: 'x',
          birthYear: 1990,
          heightCm: 180,
          dailyActivity: 'seated',
          trainingDay: [],
          trainingDaysPerWeek: 0,
          goal: null,
          sportContext: null,
        },
      }),
    ).toThrow(BodyLoadError);
  });

  it('parses the non-ok estimate statuses and rejects unknown ones', () => {
    expect(parseEstimateView({ status: 'needsInput', missing: ['weight'] })).toEqual({
      status: 'needsInput',
      missing: ['weight'],
    });
    expect(parseEstimateView({ status: 'unavailable' })).toEqual({ status: 'unavailable' });
    expect(() => parseEstimateView({ status: 'ok', estimate: {} })).toThrow(BodyLoadError);
    expect(() => parseEstimateView({ status: 'nope' })).toThrow(BodyLoadError);
  });
});

describe('createBodyApi', () => {
  it('sends no person id and returns issues with params on a 400', async () => {
    let sent: { url: string; body: string } | null = null;
    const api = createBodyApi((url, init) => {
      sent = { url, body: typeof init?.body === 'string' ? init.body : '' };
      return reply(400, {
        code: 'MEASUREMENT_INVALID',
        issues: [{ code: 'outOfBounds', path: 'weightKg', params: { min: 30, max: 250 } }],
      })();
    });
    const r = await api.save('2026-12-01', { weightKg: 10 });
    expect(sent).toEqual({ url: '/api/me/measurements/2026-12-01', body: '{"weightKg":10}' });
    expect(r).toEqual({
      ok: false,
      error: { status: 400 },
      issues: [{ code: 'outOfBounds', path: 'weightKg', params: { min: 30, max: 250 } }],
    });
  });

  it('reports a network failure and throws on a failed read', async () => {
    const api = createBodyApi(() => Promise.reject(new Error('offline')));
    expect(await api.remove('2026-12-01')).toEqual({ ok: false, error: 'network', issues: [] });
    await expect(api.list()).rejects.toBeInstanceOf(BodyLoadError);
  });

  it('posts the review claim as a boolean only', async () => {
    let body = '';
    const api = createBodyApi((_u, init) => {
      body = typeof init?.body === 'string' ? init.body : '';
      return reply(200, {})();
    });
    expect(await api.setReview(true)).toEqual({ ok: true });
    expect(body).toBe('{"confirmed":true}');
  });
});

describe('025b2 review: day read, paging and targets', () => {
  it('reads one day, pages with before= and parses the targets view', async () => {
    const urls: string[] = [];
    const bodies: Record<string, unknown> = {
      '/api/me/measurements/2026-01-01': {
        entry: { date: '2026-01-01', weightKg: 80, bodyFatPct: null, waistCm: null },
      },
      '/api/me/measurements?before=2026-03-01': { entries: [] },
      '/api/me/estimates/targets': {
        plan: true,
        days: {
          rest: {
            kcal: {
              plan: { min: 1900, max: 2100, source: 'dietitian', reviewStatus: 'pending' },
              derived: null,
              derivedPartial: false,
            },
            proteinG: { plan: null, derived: null, derivedPartial: false },
          },
        },
      },
    };
    const api = createBodyApi((url) => {
      urls.push(url);
      return reply(200, bodies[url])();
    });
    expect(await api.get('2026-01-01')).toMatchObject({ date: '2026-01-01', weightKg: 80 });
    expect(await api.list('2026-03-01')).toEqual([]);
    const v = await api.getTargets();
    expect(v.plan && v.days.rest.kcal.plan?.min).toBe(1900);
    expect(urls).toEqual(Object.keys(bodies));
  });

  it('fails closed on malformed day and targets bodies', () => {
    expect(parseEntryOrNull({ entry: null })).toBeNull();
    expect(() => parseEntryOrNull({})).toThrow(BodyLoadError);
    expect(parseTargets({ plan: false })).toEqual({ plan: false });
    expect(() => parseTargets({ plan: true })).toThrow(BodyLoadError);
    const pair = (plan: unknown) => ({
      plan: true,
      days: {
        rest: {
          kcal: { plan, derived: null, derivedPartial: false },
          proteinG: { plan: null, derived: null, derivedPartial: false },
        },
      },
    });
    expect(() =>
      parseTargets(pair({ min: 2, max: 1, source: 'dietitian', reviewStatus: 'pending' })),
    ).toThrow(BodyLoadError);
    expect(() =>
      parseTargets(pair({ min: 1, max: 2, source: 'guess', reviewStatus: 'pending' })),
    ).toThrow(BodyLoadError);
  });
});
