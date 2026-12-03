import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { t } from '@/i18n';
import { acceptFailure, createFailure, inviteFailure, renameFailure } from './errors.ts';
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

const INVITE_CODES = [
  'INVITE_EMAIL_INVALID',
  'INVITE_EMAIL_SELF',
  'INVITE_EMAIL_NOT_ALLOWED',
  'HOUSEHOLD_FULL',
  'FORBIDDEN_ROLE',
  'INVALID_HOUSEHOLD_NAME',
];
const anyError = fc.oneof(
  error,
  fc.record({
    status: fc.integer({ min: 0, max: 599 }),
    code: fc.constantFrom(...INVITE_CODES),
  }),
);

describe('inviteFailure (012e AC14)', () => {
  it.each([
    [
      { status: 400, code: 'INVITE_EMAIL_INVALID' },
      { kind: 'field', key: 'screens.household.invite.errors.emailInvalid' },
    ],
    [
      { status: 400, code: 'INVITE_EMAIL_SELF' },
      { kind: 'field', key: 'screens.household.invite.errors.emailSelf' },
    ],
    [
      { status: 400, code: 'INVITE_EMAIL_NOT_ALLOWED' },
      { kind: 'field', key: 'screens.household.invite.errors.emailNotAllowed' },
    ],
    [
      { status: 409, code: 'HOUSEHOLD_FULL' },
      { kind: 'refetch', key: 'screens.household.invite.errors.full' },
    ],
    [
      { status: 403, code: 'FORBIDDEN_ROLE' },
      { kind: 'refetch', key: 'screens.household.invite.errors.forbidden' },
    ],
    [
      { status: 500, code: undefined },
      { kind: 'form', key: 'screens.household.invite.errors.failed' },
    ],
    [
      { status: 400, code: 'INVALID_BODY' },
      { kind: 'form', key: 'screens.household.invite.errors.failed' },
    ],
    ['network', { kind: 'form', key: 'screens.household.invite.errors.failed' }],
  ] as const)('%j → %j', (e, out) => {
    expect(inviteFailure(e)).toEqual(out);
  });

  it('T3: total; a catalog key for any error, never the raw code', () => {
    fc.assert(
      fc.property(anyError, (e) => {
        const f = inviteFailure(e);
        expect(['field', 'refetch', 'form']).toContain(f.kind);
        expect(() => t(f.key)).not.toThrow();
        const code = codeOf(e);
        if (code && /^[A-Z_]{4,}$/.test(code)) expect(t(f.key)).not.toContain(code);
      }),
      { numRuns: 300, seed: 12_051 },
    );
  });
});

describe('renameFailure (012e AC15)', () => {
  it.each([
    [
      { status: 400, code: 'INVALID_HOUSEHOLD_NAME' },
      { kind: 'field', key: 'screens.household.rename.errors.nameTooLong' },
    ],
    [
      { status: 403, code: 'FORBIDDEN_ROLE' },
      { kind: 'refetch', key: 'screens.household.rename.errors.failed' },
    ],
    [
      { status: 500, code: undefined },
      { kind: 'form', key: 'screens.household.rename.errors.failed' },
    ],
    ['network', { kind: 'form', key: 'screens.household.rename.errors.failed' }],
  ] as const)('%j → %j', (e, out) => {
    expect(renameFailure(e)).toEqual(out);
  });

  it('T3: total; a catalog key for any error, never the raw code', () => {
    fc.assert(
      fc.property(anyError, (e) => {
        const f = renameFailure(e);
        expect(() => t(f.key)).not.toThrow();
        const code = codeOf(e);
        if (code && /^[A-Z_]{4,}$/.test(code)) expect(t(f.key)).not.toContain(code);
      }),
      { numRuns: 300, seed: 12_052 },
    );
  });
});
