import {
  CONTEXT_ISSUE_CODES,
  EQUIPMENT,
  addDays,
  applyHouseholdOps,
  defaultHouseholdContext,
  resolveWeek,
  validateHouseholdContext,
} from '@prato/domain';
import type { HouseholdOp } from '@prato/domain';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { t } from '@/i18n';
import {
  ContextParseError,
  createContextApi,
  parseHouseholdContextGet,
  parseHouseholdContextResponse,
} from './api';
import { ISSUE_MESSAGE, writeFailure } from './errors';
import { eventFormErrors, eventOp, upcomingEvents } from './events';
import {
  MODE_LABEL,
  formatPeriod,
  modeFormErrors,
  modeOp,
  newEntryId,
  upcomingModes,
} from './modes';
import { overlay } from './query';
import {
  KIND_HINT,
  KIND_LABEL,
  MINUTES_LADDER,
  RHYTHM_KINDS,
  chooseKind,
  minutesOptions,
  toggleBatchDay,
} from './rhythm';
import { BUSY_MINUTES, SOURCE_KEY, attendanceOp, formatLongDate, visibleDates } from './week';
import { WEEKDAY_IN_NAME, WEEKDAY_LONG, WEEKDAYS } from './weekdays';
import { labelEquipment } from '@/recipes/format';
import { syntheticContext } from '@/test/fake-context';

const IDS = ['m-a', 'm-b'];

describe('parseHouseholdContextResponse (AC8)', () => {
  it('keeps context and rev only and drops week unread', () => {
    const body = {
      context: syntheticContext(IDS),
      rev: 3,
      week: { days: [], own: { viewerId: 'm-a', sick: ['2026-01-05'], marker: 'e2e-sick-x' } },
    };
    const parsed = parseHouseholdContextResponse(body);
    expect(Object.keys(parsed).sort()).toEqual(['context', 'rev']);
    expect(JSON.stringify(parsed)).not.toContain('e2e-sick-x');
  });

  it.each([-1, 1.5, '1', null, undefined])('throws on rev %s', (rev) => {
    expect(() => parseHouseholdContextResponse({ context: syntheticContext(IDS), rev })).toThrow(
      ContextParseError,
    );
  });

  it('throws on an invalid document or a non-object', () => {
    expect(() => parseHouseholdContextResponse({ context: { v: 1 }, rev: 0 })).toThrow(
      ContextParseError,
    );
    expect(() => parseHouseholdContextResponse(null)).toThrow(ContextParseError);
  });
});

describe('createContextApi', () => {
  it('keeps only known issue codes and never server text', async () => {
    const api = createContextApi(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            code: 'CONTEXT_INVALID',
            message: 'secret',
            issues: [{ code: 'needsFreezer', path: 'x' }, { code: 'nope' }],
          }),
          { status: 400 },
        ),
      ),
    );
    expect(await api.householdOps([])).toEqual({
      ok: false,
      error: { status: 400, code: 'CONTEXT_INVALID', issues: ['needsFreezer'] },
    });
  });

  it('maps a network failure and a malformed success body', async () => {
    const down = createContextApi(() => Promise.reject(new Error('x')));
    expect(await down.householdOps([])).toEqual({ ok: false, error: 'network' });
    const bad = createContextApi(() => Promise.resolve(new Response('{}', { status: 200 })));
    expect(await bad.householdOps([])).toMatchObject({ ok: false });
  });
});

describe('writeFailure (AC6)', () => {
  it('is total and never returns a raw code', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 599 }),
        fc.option(fc.string(), { nil: undefined }),
        fc.array(fc.constantFrom(...CONTEXT_ISSUE_CODES)),
        (status, code, issues) => {
          const { key } = writeFailure({ status, code, issues });
          expect(t(key)).not.toMatch(/CONTEXT_|[a-z]+[A-Z][a-z]+/);
        },
      ),
      { seed: 29, numRuns: 200 },
    );
  });

  it('maps every issue code to a catalog message', () => {
    for (const code of CONTEXT_ISSUE_CODES) expect(t(ISSUE_MESSAGE[code])).not.toBe('');
  });
});

describe('label maps', () => {
  it('cover every equipment item and weekday', () => {
    for (const e of EQUIPMENT) expect(labelEquipment(e)).not.toBe('');
    for (const d of WEEKDAYS) {
      expect(t(WEEKDAY_LONG[d])).not.toBe('');
      expect(t(WEEKDAY_IN_NAME[d])).not.toBe('');
    }
  });
});

describe('overlay (AC5)', () => {
  it('equals the server result when the same ops succeed', () => {
    const base = syntheticContext(IDS);
    const op = fc.record({
      op: fc.constant('setPattern' as const),
      memberId: fc.constantFrom(...IDS),
      weekday: fc.constantFrom(...WEEKDAYS),
      meal: fc.constant('lunch' as const),
      value: fc.constantFrom('home' as const, 'out' as const, 'lunchbox' as const),
    });
    fc.assert(
      fc.property(
        fc.array(fc.array(op, { minLength: 1, maxLength: 3 }), { maxLength: 4 }),
        (batches) => {
          let server = base;
          for (const ops of batches as HouseholdOp[][]) {
            const r = applyHouseholdOps(server, ops, { memberIds: IDS, newId: () => 'x' });
            if (r.ok) server = r.value;
          }
          expect(overlay(base, batches as HouseholdOp[][])).toEqual(server);
        },
      ),
      { seed: 29, numRuns: 100 },
    );
  });
});

describe('rhythm helpers (029d)', () => {
  const weekday = fc.constantFrom(...WEEKDAYS);
  const rhythm = fc.record({
    kind: fc.constantFrom(...RHYTHM_KINDS),
    batchDays: fc
      .uniqueArray(weekday, { minLength: 0, maxLength: 3 })
      .map((d) => [...d].sort((a, b) => a - b)),
    fridgeDays: fc.integer({ min: 1, max: 4 }),
    useFreezer: fc.boolean(),
  });

  it('minutesOptions contains the ladder and the value, sorted, unique', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 48 }), (k) => {
        const m = k * 5;
        const opts = minutesOptions(m);
        expect(opts).toContain(m);
        for (const l of MINUTES_LADDER) expect(opts).toContain(l);
        expect(opts).toEqual([...new Set(opts)].sort((a, b) => a - b));
      }),
      { seed: 29, numRuns: 100 },
    );
  });

  it('chooseKind yields a valid rhythm and never batch with no days', () => {
    fc.assert(
      fc.property(rhythm, fc.constantFrom(...RHYTHM_KINDS), (r, kind) => {
        const next = chooseKind(r, kind);
        expect(next.kind).toBe(kind);
        if (kind === 'batch') expect(next.batchDays.length).toBeGreaterThan(0);
        const doc = {
          ...syntheticContext(IDS),
          equipment: next.useFreezer ? (['freezer'] as const) : [],
          rhythm: next,
        };
        expect(validateHouseholdContext(doc, IDS).ok).toBe(true);
      }),
      { seed: 29, numRuns: 100 },
    );
  });

  it('toggleBatchDay never exceeds 3 days or duplicates', () => {
    fc.assert(
      fc.property(rhythm, weekday, fc.boolean(), (r, day, on) => {
        const next = toggleBatchDay(r, day, on);
        if (next) {
          expect(next.batchDays.length).toBeLessThanOrEqual(3);
          expect(new Set(next.batchDays).size).toBe(next.batchDays.length);
        } else {
          expect(on).toBe(true);
          expect(r.batchDays.length).toBe(3);
        }
      }),
      { seed: 29, numRuns: 100 },
    );
  });

  it('label maps cover every kind', () => {
    for (const kind of RHYTHM_KINDS) {
      expect(t(KIND_LABEL[kind])).not.toBe('');
      expect(t(KIND_HINT[kind])).not.toBe('');
    }
  });
});

const MONDAY = '2025-12-08';
const days = (start: string, n = 7) =>
  Array.from({ length: n }, (_, i) => ({ date: addDays(start as '2025-12-08', i) }));

describe('parseHouseholdContextGet (029e AC7)', () => {
  const body = (week: unknown) => ({ context: syntheticContext(IDS), rev: 1, week });

  it('returns exactly context, rev and weekStart; week.own leaves no trace', () => {
    const parsed = parseHouseholdContextGet(
      body({ days: days(MONDAY), own: { viewerId: 'm-a', sick: ['marker-own-x'] } }),
    );
    expect(Object.keys(parsed).sort()).toEqual(['context', 'rev', 'weekStart']);
    expect(parsed.weekStart).toBe(MONDAY);
    expect(JSON.stringify(parsed)).not.toContain('marker-own-x');
  });

  it('throws on a missing or malformed week', () => {
    for (const week of [
      undefined,
      null,
      {},
      { days: 'x' },
      { days: days(MONDAY, 6) },
      { days: days(MONDAY, 8) },
    ]) {
      expect(() => parseHouseholdContextGet(body(week))).toThrow(ContextParseError);
    }
    expect(() => parseHouseholdContextGet(body({ days: days('2025-12-09') }))).toThrow(
      ContextParseError,
    );
    expect(() => parseHouseholdContextGet(body({ days: [1, 2, 3, 4, 5, 6, 7] }))).toThrow(
      ContextParseError,
    );
  });

  it('throws on any non-consecutive or non-ISO date (property)', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 6 }),
        fc.oneof(
          fc.constant('2025-13-40'),
          fc.constant('x'),
          fc.integer({ min: 1, max: 40 }).map((n) => addDays(MONDAY, 7 + n)),
        ),
        (i, bad) => {
          const list = days(MONDAY).map((d) => ({ ...d }));
          list[i] = { date: bad };
          expect(() => parseHouseholdContextGet(body({ days: list }))).toThrow(ContextParseError);
        },
      ),
      { seed: 29, numRuns: 100 },
    );
  });
});

describe('week helpers (029e)', () => {
  it('formatLongDate', () => {
    expect(formatLongDate('2026-01-01')).toBe('1 de janeiro');
    expect(formatLongDate('2028-02-29')).toBe('29 de fevereiro');
    expect(formatLongDate('2025-12-10')).toBe('10 de dezembro');
  });

  it('SOURCE_KEY covers every source', () => {
    expect(Object.keys(SOURCE_KEY).sort()).toEqual([
      'away',
      'event',
      'holiday',
      'override',
      'pattern',
    ]);
  });

  it('visibleDates: consecutive, inside the week, never empty, all >= today when any is', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -10, max: 20 }),
        fc.constantFrom('this', 'next'),
        (offset, which) => {
          const today = addDays(MONDAY, offset);
          const out = visibleDates(MONDAY, today, which);
          expect(out.length).toBeGreaterThan(0);
          out.forEach((d, i) => {
            expect(d).toBe(addDays(out[0] as never, i));
            expect(d >= MONDAY && d <= addDays(MONDAY, 13)).toBe(true);
          });
          if (which === 'next') expect(out).toHaveLength(7);
          else if (offset <= 6) expect(out.every((d) => d >= today)).toBe(true);
          else expect(out).toHaveLength(7);
        },
      ),
      { seed: 29, numRuns: 100 },
    );
  });

  it('attendanceOp then resolve yields the value and never stores a redundant override', () => {
    const memberIds = IDS;
    fc.assert(
      fc.property(
        fc.constantFrom(...IDS),
        fc.integer({ min: 0, max: 6 }),
        fc.constantFrom('lunch', 'dinner'),
        fc.constantFrom('home', 'out', 'lunchbox'),
        fc.constantFrom('home', 'out', 'lunchbox'),
        (memberId, d, meal, first, value) => {
          fc.pre(meal === 'lunch' || (value !== 'lunchbox' && first !== 'lunchbox'));
          const date = addDays(MONDAY, d);
          let doc = syntheticContext(IDS);
          for (const v of [first, value] as const) {
            const op = attendanceOp(doc, memberIds, memberId, date, meal, v);
            const r = applyHouseholdOps(doc, [op], { memberIds, newId: () => 'x' });
            expect(r.ok).toBe(true);
            if (!r.ok) return;
            doc = r.value;
            const got = resolveWeek({ household: doc, memberIds, start: date }).days[0]?.meals[meal]
              .attendance[memberId]?.value;
            expect(got).toBe(v);
            const base = resolveWeek({
              household: { ...doc, attendance: [] },
              memberIds,
              start: date,
            }).days[0]?.meals[meal].attendance[memberId]?.value;
            expect(doc.attendance.every((a) => a.value !== base)).toBe(true);
          }
        },
      ),
      { seed: 29, numRuns: 100 },
    );
  });

  it('BUSY_MINUTES is 15', () => {
    expect(BUSY_MINUTES).toBe(15);
  });
});

describe('modes helpers (029f)', () => {
  const doc = defaultHouseholdContext(['m-a', 'm-b']);
  const isoDay = fc.integer({ min: 0, max: 800 }).map((n) => addDays('2025-01-01', n));

  it('upcomingModes keeps exactly to >= today, sorted by (from, id)', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            id: fc.stringMatching(/^[a-z]{1,4}$/),
            kind: fc.constantFrom('holiday', 'away'),
            from: isoDay,
            to: isoDay,
          }),
          { maxLength: 12 },
        ),
        isoDay,
        (modes, today) => {
          const out = upcomingModes(modes, today);
          expect(out.every((m) => m.to >= today)).toBe(true);
          expect(out).toHaveLength(modes.filter((m) => m.to >= today).length);
          out.forEach((b, i) => {
            const a = out[i - 1];
            if (a) expect(a.from < b.from || (a.from === b.from && a.id <= b.id)).toBe(true);
          });
        },
      ),
      { seed: 29, numRuns: 100 },
    );
  });

  it('modeFormErrors is total and empty iff the domain accepts the op', () => {
    fc.assert(
      fc.property(
        fc.oneof(fc.string({ maxLength: 12 }), isoDay, fc.constant('2027-02-29')),
        fc.oneof(fc.string({ maxLength: 12 }), isoDay, fc.constant('')),
        fc.constantFrom('holiday', 'away'),
        (from, to, kind) => {
          const op = modeOp({ kind, from, to }, 'abc');
          const accepted = applyHouseholdOps(doc, [op], {
            memberIds: ['m-a', 'm-b'],
            newId: () => 'x',
          }).ok;
          expect(Object.keys(modeFormErrors(doc, op)).length === 0).toBe(accepted);
        },
      ),
      { seed: 29, numRuns: 200 },
    );
  });

  it('newEntryId always passes the domain id check; re-applying a put leaves one entry', () => {
    for (let i = 0; i < 20; i += 1) {
      const id = newEntryId();
      expect(id).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
      const op = modeOp({ kind: 'away', from: '2026-01-01', to: '2026-01-02' }, id);
      const ctx = { memberIds: ['m-a', 'm-b'], newId: () => 'x' };
      const once = applyHouseholdOps(doc, [op], ctx);
      expect(once.ok).toBe(true);
      if (!once.ok) return;
      const twice = applyHouseholdOps(once.value, [op], ctx);
      expect(twice.ok && twice.value.modes).toHaveLength(1);
      expect(overlay(doc, [[op]]).modes).toEqual(once.value.modes);
    }
  });

  it('formatPeriod: single day, range, year boundary, other year', () => {
    expect(formatPeriod('2025-12-23', '2025-12-23', '2025-12-10')).toBe('23 de dezembro');
    expect(formatPeriod('2025-12-23', '2025-12-28', '2025-12-10')).toBe(
      'De 23 de dezembro a 28 de dezembro',
    );
    expect(formatPeriod('2025-12-30', '2026-01-03', '2025-12-10')).toBe(
      'De 30 de dezembro de 2025 a 3 de janeiro de 2026',
    );
    expect(formatPeriod('2026-12-28', '2026-12-28', '2025-12-10')).toBe('28 de dezembro de 2026');
  });

  it('MODE_LABEL covers both kinds', () => {
    expect(Object.keys(MODE_LABEL).sort()).toEqual(['away', 'holiday']);
  });
});

describe('recurring events helpers (029h)', () => {
  const base = defaultHouseholdContext(['m-a', 'm-b']);
  const draft = {
    label: 'Jantar',
    anchor: '2026-01-02',
    every: 1 as const,
    until: '',
    meal: 'dinner' as const,
    members: ['m-a'],
    effect: 'out' as const,
    minutes: 15,
  };

  it('upcomingEvents keeps events not ended, by next occurrence, label, id', () => {
    const mk = (id: string, label: string, anchor: string, until?: string) => ({
      id,
      label,
      anchor,
      every: 1 as const,
      meal: 'dinner' as const,
      members: ['m-a'],
      effect: 'out' as const,
      ...(until ? { until } : {}),
    });
    const out = upcomingEvents(
      [
        mk('c', 'B', '2026-01-09'),
        mk('a', 'A', '2026-01-09'),
        mk('old', 'Old', '2025-01-01', '2025-12-31'),
        mk('first', 'Z', '2026-01-02'),
      ],
      '2026-01-01',
    );
    expect(out.map((e) => e.id)).toEqual(['first', 'a', 'c']);
  });

  it('eventOp omits an empty until and minutes for "out"', () => {
    const op = eventOp(draft, 'x');
    expect(op).toEqual({
      op: 'putEvent',
      event: {
        id: 'x',
        label: 'Jantar',
        anchor: '2026-01-02',
        every: 1,
        meal: 'dinner',
        members: ['m-a'],
        effect: 'out',
      },
    });
  });

  it('eventFormErrors is total and empty exactly when the domain accepts the op', () => {
    fc.assert(
      fc.property(
        fc.string({ maxLength: 80 }),
        fc.oneof(fc.constant(''), fc.string({ maxLength: 12 })),
        fc.oneof(fc.constant(''), fc.string({ maxLength: 12 })),
        fc.subarray(['m-a', 'm-b', 'zz']),
        (label, anchor, until, members) => {
          const op = eventOp({ ...draft, label, anchor, until, members }, 'x');
          const accepted = applyHouseholdOps(base, [op], {
            memberIds: ['m-a', 'm-b'],
            newId: () => 'n',
          }).ok;
          const errs = eventFormErrors(base, op);
          expect(Object.keys(errs).length === 0).toBe(accepted);
        },
      ),
      { numRuns: 200, seed: 7 },
    );
  });
});
