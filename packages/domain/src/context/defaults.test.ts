/* eslint-disable @typescript-eslint/no-non-null-assertion -- test indexing of fixed-size fixtures */
import { describe, expect, it } from 'vitest';
import { defaultHouseholdContext, defaultPersonContext } from './defaults';

describe('defaults', () => {
  it('household defaults', () => {
    const d = defaultHouseholdContext(['m-a', 'm-b']);
    expect(d.v).toBe(1);
    expect(d.equipment).toEqual([]);
    expect(d.rhythm).toEqual({
      kind: 'everyMeal',
      batchDays: [],
      fridgeDays: 3,
      useFreezer: false,
    });
    expect(d.cooking.map((c) => c.lunch.minutes)).toEqual([30, 30, 30, 30, 30, 60, 60]);
    expect(d.cooking.every((c) => c.dinner.cook === 'either' && c.lunch.cook === 'either')).toBe(
      true,
    );
    expect(Object.keys(d.pattern)).toEqual(['m-a', 'm-b']);
    expect(d.pattern['m-b']!.every((p) => p.lunch === 'home' && p.dinner === 'home')).toBe(true);
    expect([d.attendance, d.busy, d.modes, d.events]).toEqual([[], [], [], []]);
  });
  it('person defaults', () => {
    expect(defaultPersonContext()).toEqual({ v: 1, modes: [] });
  });
});
/* eslint-enable @typescript-eslint/no-non-null-assertion -- end of fixture indexing */
