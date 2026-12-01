import { describe, expect, it } from 'vitest';
import { isUniqueViolation } from './errors.ts';

describe('isUniqueViolation (029b)', () => {
  it('matches 23505 on the error or a wrapped cause', () => {
    expect(isUniqueViolation({ code: '23505' })).toBe(true);
    expect(isUniqueViolation(new Error('x', { cause: { code: '23505' } }))).toBe(true);
  });
  it.each([null, undefined, 'x', new Error('23505'), { code: '23514' }, { code: 23505 }])(
    'rejects %j',
    (e) => {
      expect(isUniqueViolation(e)).toBe(false);
    },
  );
});
