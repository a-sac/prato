import { describe, expect, it } from 'vitest';
import { canStep } from './recurring';

describe('canStep', () => {
  it('is false at the bounds and true inside them', () => {
    expect(canStep(1, 'unit', -1)).toBe(false);
    expect(canStep(50, 'unit', 1)).toBe(false);
    expect(canStep(3, 'unit', 1)).toBe(true);
    expect(canStep(25_000, 'g', 1)).toBe(false);
  });
});
