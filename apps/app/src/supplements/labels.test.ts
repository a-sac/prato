import { describe, expect, it } from 'vitest';
import { doseLabel } from './labels';

describe('doseLabel', () => {
  it('uses the singular up to 1 and the plural above', () => {
    expect(doseLabel({ amount: 0.25, unit: 'scoop' })).toBe('0,25 medida');
    expect(doseLabel({ amount: 0.5, unit: 'tablet' })).toBe('0,5 comprimido');
    expect(doseLabel({ amount: 1, unit: 'tablet' })).toBe('1 comprimido');
    expect(doseLabel({ amount: 1.5, unit: 'tablet' })).toBe('1,5 comprimidos');
  });
});
