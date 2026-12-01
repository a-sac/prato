import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { can, HOUSEHOLD_ACTIONS, HOUSEHOLD_ROLES } from './roles';

const RUNS = { numRuns: 200, seed: 12_002 };
const roleArb = fc.constantFrom(...HOUSEHOLD_ROLES);
const actionArb = fc.constantFrom(...HOUSEHOLD_ACTIONS);

describe('D2 can(role, action)', () => {
  it('is total over role × action and returns a boolean', () => {
    fc.assert(
      fc.property(roleArb, actionArb, (r, a) => typeof can(r, a) === 'boolean'),
      RUNS,
    );
  });

  it('the owner can do every action', () => {
    fc.assert(
      fc.property(actionArb, (a) => can('owner', a)),
      RUNS,
    );
  });

  it('the partner cannot invite', () => {
    expect(HOUSEHOLD_ACTIONS).toContain('invite');
    expect(can('partner', 'invite')).toBe(false);
  });

  it('rejects anything outside the role and action unions at runtime', () => {
    fc.assert(
      fc.property(fc.string(), (s) => {
        fc.pre(!(HOUSEHOLD_ROLES as readonly string[]).includes(s));
        return !can(s as 'owner', 'invite');
      }),
      RUNS,
    );
  });
});
