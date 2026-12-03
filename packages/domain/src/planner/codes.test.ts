import { describe, expect, it } from 'vitest';
import { INELIGIBLE_REASONS } from './eligible';
import {
  DIET_WHY,
  FIXED_REFUSAL_CODES,
  RELAX_CODES,
  SHARED_WHY,
  UNFILLED_CODES,
  VIOLATION_CODES,
} from './types';
import { PLANNER_ISSUE_CODES } from './validate';

describe('planner codes (N3)', () => {
  it.each([
    ['SHARED_WHY', SHARED_WHY],
    ['DIET_WHY', DIET_WHY],
    ['RELAX_CODES', RELAX_CODES],
    ['VIOLATION_CODES', VIOLATION_CODES],
    ['PLANNER_ISSUE_CODES', PLANNER_ISSUE_CODES],
    ['UNFILLED_CODES', UNFILLED_CODES],
    ['FIXED_REFUSAL_CODES', FIXED_REFUSAL_CODES],
    ['INELIGIBLE_REASONS', INELIGIBLE_REASONS],
  ] as const)('%s are unique, non-empty and at most 16 characters', (_, codes) => {
    expect(new Set(codes).size).toBe(codes.length);
    for (const c of codes) {
      expect(c.length).toBeGreaterThan(0);
      expect(c.length).toBeLessThanOrEqual(16);
    }
  });
});
