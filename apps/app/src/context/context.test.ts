import { CONTEXT_ISSUE_CODES, EQUIPMENT, applyHouseholdOps } from '@prato/domain';
import type { HouseholdOp } from '@prato/domain';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { t } from '@/i18n';
import { ContextParseError, createContextApi, parseHouseholdContextResponse } from './api';
import { ISSUE_MESSAGE, writeFailure } from './errors';
import { overlay } from './query';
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
