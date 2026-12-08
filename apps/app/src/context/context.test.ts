import {
  CONTEXT_ISSUE_CODES,
  EQUIPMENT,
  applyHouseholdOps,
  validateHouseholdContext,
} from '@prato/domain';
import type { HouseholdOp } from '@prato/domain';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { t } from '@/i18n';
import { ContextParseError, createContextApi, parseHouseholdContextResponse } from './api';
import { ISSUE_MESSAGE, writeFailure } from './errors';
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
