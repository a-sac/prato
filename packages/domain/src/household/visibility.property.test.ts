import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { deepFreeze } from '../../test/arbitraries/plan-rules';
import { addDays, weekdayOf } from '../dates';
import { can } from './roles';
import {
  DEFAULT_SHARING,
  DIET_CATEGORIES,
  DIET_FACETS,
  FACETS,
  type Facet,
  MEASUREMENT_LEVELS,
  parseSharingPatch,
  projectForViewer,
  type SharingPrefs,
  toMeasurementLevel,
  TREND_DEADBAND,
  trendOf,
  visibleFacets,
} from './visibility';

const RUNS = { numRuns: 300, seed: 12_002 } as const;
const SWITCHES = [
  'personalMeals',
  'portions',
  ...DIET_CATEGORIES.filter((c) => c !== 'measurements'),
] as const;
const KEYS = [...SWITCHES, 'measurements'] as const;

const arbId = fc.constantFrom('p1', 'p2', 'p3');
const arbLevel = fc.constantFrom(...MEASUREMENT_LEVELS);
const arbPrefs: fc.Arbitrary<SharingPrefs> = fc.record({
  personalMeals: fc.boolean(),
  portions: fc.boolean(),
  plan: fc.boolean(),
  goals: fc.boolean(),
  logs: fc.boolean(),
  supplements: fc.boolean(),
  training: fc.boolean(),
  measurements: arbLevel,
});
const arbDietOff = fc
  .record({ personalMeals: fc.boolean(), portions: fc.boolean() })
  .map((m): SharingPrefs => ({ ...DEFAULT_SHARING, ...m }));
const arbTag = fc.constantFrom<Facet | 'household'>(...FACETS, 'household');
/** A row of up to 12 keys with a random facet map over exactly those keys. */
const arbRowAndMap = fc
  .uniqueArray(fc.constantFrom(...'abcdefghijkl'.split('')), { maxLength: 12 })
  .chain((keys) =>
    fc.record({
      row: fc.record(Object.fromEntries(keys.map((k) => [k, fc.jsonValue()]))),
      map: fc.record(Object.fromEntries(keys.map((k) => [k, arbTag]))),
    }),
  ) as fc.Arbitrary<{ row: Record<string, unknown>; map: Record<string, Facet | 'household'> }>;

function expected(p: SharingPrefs): Record<Facet, boolean> {
  return {
    mealName: p.personalMeals,
    portion: p.portions,
    plan: p.plan,
    goals: p.goals,
    logs: p.logs,
    measurementsTrend: p.measurements !== 'off',
    measurements: p.measurements === 'full',
    supplements: p.supplements,
    training: p.training,
    self: false,
  };
}

describe('constants (AC1)', () => {
  it('has the ADR-020/ADR-033 defaults and the facet lists', () => {
    expect(DEFAULT_SHARING).toEqual({
      personalMeals: true,
      portions: true,
      plan: false,
      goals: false,
      logs: false,
      supplements: false,
      training: false,
      measurements: 'off',
    });
    expect(Object.isFrozen(DEFAULT_SHARING)).toBe(true);
    expect(DIET_FACETS).toEqual([
      'plan',
      'goals',
      'logs',
      'measurementsTrend',
      'measurements',
      'supplements',
      'training',
    ]);
    expect(FACETS).toHaveLength(10);
  });

  it('only the owner may rename the household', () => {
    expect(can('owner', 'renameHousehold')).toBe(true);
    expect(can('partner', 'renameHousehold')).toBe(false);
  });
});

describe('visibleFacets (AC1)', () => {
  it('V1 default private: diet switches off give at most the two meal facets', () => {
    fc.assert(
      fc.property(arbId, arbId, arbDietOff, arbRowAndMap, (v, s, prefs, { row, map }) => {
        fc.pre(v !== s);
        const r = visibleFacets(v, s, prefs);
        expect(r.every((f) => f === 'mealName' || f === 'portion')).toBe(true);
        const out = projectForViewer(row, map, r);
        for (const k of Object.keys(out)) {
          const tag = map[k];
          expect(tag === 'self' || (DIET_FACETS as readonly string[]).includes(tag ?? '')).toBe(
            false,
          );
        }
      }),
      RUNS,
    );
  });

  it('V2 the subject sees every facet', () => {
    fc.assert(
      fc.property(arbId, arbPrefs, (id, prefs) => {
        expect(visibleFacets(id, id, prefs)).toEqual(FACETS);
      }),
      RUNS,
    );
  });

  it('V3 each facet iff its switch, in FACETS order; self never; monotone', () => {
    fc.assert(
      fc.property(arbId, arbId, arbPrefs, fc.constantFrom(...KEYS), (v, s, prefs, off) => {
        fc.pre(v !== s);
        const r = visibleFacets(v, s, prefs);
        const exp = expected(prefs);
        expect(r).toEqual(FACETS.filter((f) => exp[f]));
        expect(r).not.toContain('self');
        if (r.includes('measurements')) expect(r).toContain('measurementsTrend');
        const lowered: SharingPrefs =
          off === 'measurements'
            ? {
                ...prefs,
                measurements: prefs.measurements === 'full' ? 'trend' : 'off',
              }
            : { ...prefs, [off]: false };
        for (const f of visibleFacets(v, s, lowered)) expect(r).toContain(f);
      }),
      RUNS,
    );
  });

  it('V3b fails closed on un-normalized prefs: only exact true and exact levels open', () => {
    const junkValue = fc.oneof(
      fc.constantFrom<unknown>(
        'true',
        1,
        'on',
        'yes',
        'FULL',
        'full ',
        ' full',
        'Trend',
        'TREND',
        '',
        null,
        undefined,
        {},
        [],
      ),
      fc.jsonValue(),
    );
    const junkPrefs = fc.dictionary(fc.constantFrom(...KEYS), junkValue);
    fc.assert(
      fc.property(arbId, arbId, junkPrefs, (v, s, raw) => {
        fc.pre(v !== s);
        const r = visibleFacets(v, s, raw as unknown as SharingPrefs);
        const on = (k: string) => raw[k] === true;
        const exp: Record<Facet, boolean> = {
          mealName: on('personalMeals'),
          portion: on('portions'),
          plan: on('plan'),
          goals: on('goals'),
          logs: on('logs'),
          measurementsTrend: raw.measurements === 'trend' || raw.measurements === 'full',
          measurements: raw.measurements === 'full',
          supplements: on('supplements'),
          training: on('training'),
          self: false,
        };
        expect(r).toEqual(FACETS.filter((f) => exp[f]));
      }),
      RUNS,
    );
  });

  it('V3c junk ids and junk prefs never grant the subject view or any facet by default', () => {
    const junkId = fc.constantFrom<unknown>('', null, undefined, 0, {}, []);
    fc.assert(
      fc.property(junkId, arbPrefs, (id, prefs) => {
        expect(visibleFacets(id as string, id as string, prefs)).toEqual([]);
        expect(visibleFacets(id as string, 'p1', prefs)).toEqual([]);
        expect(visibleFacets('p1', id as string, prefs)).toEqual([]);
      }),
      RUNS,
    );
    for (const junk of [null, undefined, 'full', 1, true]) {
      expect(visibleFacets('p1', 'p2', junk as unknown as SharingPrefs)).toEqual([]);
    }
  });
});

describe('projectForViewer (AC2)', () => {
  it('V4 keeps exactly the visible or household keys, same values, input untouched', () => {
    fc.assert(
      fc.property(arbRowAndMap, fc.subarray([...FACETS]), ({ row, map }, visible) => {
        const frozen = deepFreeze(JSON.parse(JSON.stringify(row)) as typeof row);
        const snapshot = JSON.stringify(frozen);
        const out = projectForViewer(frozen, map, visible);
        const keep = Object.keys(row).filter((k) => {
          const tag = map[k];
          return tag === 'household' || (tag !== undefined && visible.includes(tag));
        });
        expect(Object.keys(out).sort()).toEqual(keep.sort());
        for (const k of keep) expect(out[k]).toBe(frozen[k]);
        expect(JSON.stringify(frozen)).toBe(snapshot);
        expect(out).not.toBe(frozen);
      }),
      RUNS,
    );
  });

  it('omits hidden keys instead of nulling them', () => {
    const row = { name: 'x', dose: 3, shared: true };
    const out = projectForViewer(
      row,
      { name: 'mealName', dose: 'supplements', shared: 'household' },
      ['mealName'],
    );
    expect(out).toEqual({ name: 'x', shared: true });
    expect('dose' in out).toBe(false);
  });
});

describe('parseSharingPatch / toMeasurementLevel (AC4)', () => {
  it('V5 never throws; ok values hold only known keys with valid values', () => {
    fc.assert(
      fc.property(fc.jsonValue(), (input) => {
        const r = parseSharingPatch(input);
        if (!r.ok) {
          expect(r.error).toBe('INVALID_SHARING');
          return;
        }
        const keys = Object.keys(r.value);
        expect(keys.length).toBeGreaterThan(0);
        for (const k of keys) {
          expect(KEYS as readonly string[]).toContain(k);
          const v = (r.value as Record<string, unknown>)[k];
          if (k === 'measurements') expect(MEASUREMENT_LEVELS).toContain(v);
          else expect(typeof v).toBe('boolean');
        }
      }),
      RUNS,
    );
  });

  it('V5 accepts any valid partial prefs plus unknown keys, dropping the unknown ones', () => {
    fc.assert(
      fc.property(
        fc.record(
          {
            personalMeals: fc.boolean(),
            portions: fc.boolean(),
            plan: fc.boolean(),
            goals: fc.boolean(),
            logs: fc.boolean(),
            supplements: fc.boolean(),
            training: fc.boolean(),
            measurements: arbLevel,
          },
          { requiredKeys: [] },
        ),
        fc.dictionary(
          fc.constantFrom('personId', 'diet', 'self', 'measurementsTrend', 'x'),
          fc.jsonValue(),
        ),
        (patch, extra) => {
          fc.pre(Object.keys(patch).length > 0);
          const r = parseSharingPatch({ ...extra, ...patch });
          expect(r).toEqual({ ok: true, value: patch });
        },
      ),
      RUNS,
    );
  });

  it.each([
    null,
    [],
    [{ plan: true }],
    'plan',
    3,
    {},
    { personId: 'p2' },
    { plan: 'true' },
    { plan: 1 },
    { measurements: 'Full' },
    { measurements: true },
    { plan: true, goals: null },
  ])('rejects %j', (input) => {
    expect(parseSharingPatch(input)).toEqual({ ok: false, error: 'INVALID_SHARING' });
  });

  it('V5 toMeasurementLevel fails closed', () => {
    fc.assert(
      fc.property(fc.oneof(fc.string(), fc.jsonValue()), (raw) => {
        const level = toMeasurementLevel(raw);
        expect(level).toBe(raw === 'trend' || raw === 'full' ? raw : 'off');
      }),
      RUNS,
    );
    expect(toMeasurementLevel('trend')).toBe('trend');
    expect(toMeasurementLevel('full')).toBe('full');
    expect(toMeasurementLevel(' full')).toBe('off');
  });
});

const MONDAY = '2026-01-05';
const arbPoint = fc.record({
  date: fc.integer({ min: 0, max: 60 }).map((d) => addDays(MONDAY, d)),
  value: fc.integer({ min: 1_000_000, max: 9_999_999 }),
});

describe('trendOf (AC3)', () => {
  it('V6 hides values and days: null or exactly three week-level keys', () => {
    fc.assert(
      fc.property(fc.array(arbPoint, { maxLength: 20 }), (points) => {
        const t = trendOf(points);
        const doubled = trendOf(points.map((p) => ({ ...p, value: p.value * 2 })));
        expect(doubled).toEqual(t);
        const weeks = new Set(points.map((p) => addDays(p.date, -weekdayOf(p.date))));
        if (weeks.size < 2) {
          expect(t).toBeNull();
          return;
        }
        if (!t) throw new Error('expected a trend');
        expect(Object.keys(t).sort()).toEqual(['direction', 'fromWeek', 'toWeek']);
        expect(weekdayOf(t.fromWeek)).toBe(0);
        expect(weekdayOf(t.toWeek)).toBe(0);
        expect(t.fromWeek < t.toWeek).toBe(true);
        const json = JSON.stringify(t);
        for (const p of points) {
          expect(json).not.toContain(String(p.value));
          if (weekdayOf(p.date) !== 0) expect(json).not.toContain(p.date);
        }
      }),
      RUNS,
    );
  });

  it('V6 with measurements at trend, projection drops every measurements key', () => {
    fc.assert(
      fc.property(arbId, arbId, arbPrefs, arbRowAndMap, (v, s, prefs, { row, map }) => {
        fc.pre(v !== s);
        const visible = visibleFacets(v, s, { ...prefs, measurements: 'trend' });
        const out = projectForViewer(row, map, visible);
        for (const k of Object.keys(out)) expect(map[k]).not.toBe('measurements');
      }),
      RUNS,
    );
  });

  it('compares the two latest weeks by mean with a 1% dead band', () => {
    expect(TREND_DEADBAND).toBe(0.01);
    const w1 = MONDAY;
    const w2 = addDays(MONDAY, 7);
    const w3 = addDays(MONDAY, 14);
    const at = (date: string, value: number) => ({ date, value });
    // Older week 1 is ignored: only w2 vs w3 count.
    expect(trendOf([at(w1, 10), at(w2, 100), at(addDays(w2, 3), 100), at(w3, 100.9)])).toEqual({
      direction: 'stable',
      fromWeek: w2,
      toWeek: w3,
    });
    expect(trendOf([at(w2, 100), at(addDays(w3, 6), 101)])).toEqual({
      direction: 'up',
      fromWeek: w2,
      toWeek: w3,
    });
    expect(trendOf([at(addDays(w3, 2), 98), at(addDays(w2, 1), 100)])).toEqual({
      direction: 'down',
      fromWeek: w2,
      toWeek: w3,
    });
    // A gap week is skipped: the two latest weeks with data.
    expect(trendOf([at(w1, 70), at(w3, 80)])).toEqual({
      direction: 'up',
      fromWeek: w1,
      toWeek: w3,
    });
    expect(trendOf([at(w2, 0), at(w3, 0)])?.direction).toBe('stable');
    expect(trendOf([at(w2, 0), at(w3, 0.1)])?.direction).toBe('up');
  });

  it('ignores invalid points and never throws', () => {
    const w2 = addDays(MONDAY, 7);
    expect(trendOf([])).toBeNull();
    expect(trendOf([{ date: MONDAY, value: 1 }])).toBeNull();
    expect(
      trendOf([
        { date: MONDAY, value: Number.NaN },
        { date: '2026-02-30', value: 1 },
        { date: 'x', value: 1 },
        { date: w2, value: Number.POSITIVE_INFINITY },
        { date: w2, value: 5 },
      ]),
    ).toBeNull();
    fc.assert(
      fc.property(
        fc.array(
          fc.record({ date: fc.oneof(fc.string(), fc.constant(MONDAY)), value: fc.double() }),
        ),
        (pts) => {
          expect(() => trendOf(pts)).not.toThrow();
        },
      ),
      RUNS,
    );
    expect(trendOf(null as never)).toBeNull();
  });
});
