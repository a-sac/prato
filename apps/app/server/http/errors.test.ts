import { describe, expect, it } from 'vitest';
import { ScopeViolation } from '../db/scoped.ts';
import { errorLogLine } from './errors.ts';

describe('errorLogLine (012 AC10)', () => {
  it('keeps the class name and the SQLSTATE only', () => {
    const e = new Error('Failed query: select 1\nparams: a@example.com', {
      cause: { code: '23505' },
    });
    expect(errorLogLine(e)).toBe('internal:Error:23505');
  });

  it('logs a ScopeViolation by name, without its table or code', () => {
    expect(errorLogLine(new ScopeViolation('scope_key', 'nutrition_profile'))).toBe(
      'internal:ScopeViolation',
    );
  });

  it.each([
    ['a non-identifier name', Object.assign(new Error('x'), { name: 'Pessoa A <a@example.com>' })],
    ['a non-error', 'a@example.com'],
    ['a bad code', Object.assign(new Error('x'), { code: 'a@example.com' })],
  ])('falls back on %s', (_label, e) => {
    expect(errorLogLine(e)).toBe('internal:Error');
  });
});
