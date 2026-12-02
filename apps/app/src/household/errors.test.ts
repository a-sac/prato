import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { t } from '@/i18n';
import { acceptFailure, createFailure } from './errors.ts';
import type { HouseholdError } from './api.ts';

const error = fc.oneof(
  fc.constant('network' as const),
  fc.record({
    status: fc.integer({ min: 0, max: 599 }),
    code: fc.option(
      fc.oneof(
        fc.string(),
        fc.constantFrom(
          'INVITE_PENDING',
          'INVALID_HOUSEHOLD_NAME',
          'ALREADY_IN_HOUSEHOLD',
          'INVITE_INVALID',
          'FORBIDDEN_ROLE',
        ),
      ),
      { nil: undefined },
    ),
  }),
);

const KEYS = [
  'screens.household.create.errors.invitePending',
  'screens.household.create.errors.nameTooLong',
  'screens.household.create.errors.failed',
];

const codeOf = (e: HouseholdError) => (e === 'network' ? undefined : e.code);

describe('createFailure (012c AC3)', () => {
  it.each([
    [
      { status: 409, code: 'INVITE_PENDING' },
      { kind: 'form', key: 'screens.household.create.errors.invitePending' },
    ],
    [
      { status: 400, code: 'INVALID_HOUSEHOLD_NAME' },
      { kind: 'name', key: 'screens.household.create.errors.nameTooLong' },
    ],
    [{ status: 409, code: 'ALREADY_IN_HOUSEHOLD' }, { kind: 'already' }],
    [
      { status: 500, code: undefined },
      { kind: 'form', key: 'screens.household.create.errors.failed' },
    ],
    [
      { status: 400, code: 'INVALID_BODY' },
      { kind: 'form', key: 'screens.household.create.errors.failed' },
    ],
    ['network', { kind: 'form', key: 'screens.household.create.errors.failed' }],
  ] as const)('%j → %j', (e, out) => {
    expect(createFailure(e)).toEqual(out);
  });

  it('T3: total; always a catalog key, never the input code', () => {
    fc.assert(
      fc.property(error, (e) => {
        const f = createFailure(e);
        if (f.kind === 'already') return;
        expect(KEYS).toContain(f.key);
        expect(() => t(f.key)).not.toThrow();
        const code = codeOf(e);
        if (code && /^[A-Z_]{4,}$/.test(code)) expect(t(f.key)).not.toContain(code);
      }),
      { numRuns: 300, seed: 12_033 },
    );
  });
});

describe('acceptFailure (012c AC8)', () => {
  it.each([
    [{ status: 400, code: 'INVITE_INVALID' }, 'invalid'],
    [{ status: 400, code: undefined }, 'invalid'],
    [{ status: 400, code: 'SOMETHING_ELSE' }, 'invalid'],
    [{ status: 409, code: 'ALREADY_IN_HOUSEHOLD' }, 'already'],
    [{ status: 409, code: 'OTHER' }, 'retry'],
    [{ status: 500, code: undefined }, 'retry'],
    [{ status: 503, code: 'ALREADY_IN_HOUSEHOLD' }, 'retry'],
    ['network', 'retry'],
  ] as const)('%j → %s', (e, out) => {
    expect(acceptFailure(e)).toBe(out);
  });

  it('T3: total over any status and code', () => {
    fc.assert(
      fc.property(error, (e) => {
        expect(['invalid', 'already', 'retry']).toContain(acceptFailure(e));
      }),
      { numRuns: 300, seed: 12_034 },
    );
  });
});
