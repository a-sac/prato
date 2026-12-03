import { describe, expect, it } from 'vitest';
import { defaultHouseholdContext } from './defaults';
import { diffWeeks } from './diff';
import { resolveWeek } from './resolve';

describe('diffWeeks', () => {
  it('reports kinds in fixed order', () => {
    const ids = ['m-a', 'm-b'];
    const h = defaultHouseholdContext(ids);
    const a = resolveWeek({ household: h, memberIds: ids, start: '2026-11-30' });
    const b = resolveWeek({
      household: {
        ...h,
        attendance: [{ memberId: 'm-a', date: '2026-11-30', meal: 'lunch', value: 'lunchbox' }],
      },
      memberIds: ids,
      start: '2026-11-30',
    });
    expect(diffWeeks(a, b)).toEqual([
      { date: '2026-11-30', meal: 'lunch', kinds: ['diners', 'lunchboxes', 'cook'] },
    ]);
  });
  it('ignores days missing from b', () => {
    const h = defaultHouseholdContext(['m-a']);
    const a = resolveWeek({ household: h, memberIds: ['m-a'], start: '2026-11-30' });
    const b = resolveWeek({ household: h, memberIds: ['m-a'], start: '2026-12-01' });
    expect(diffWeeks(a, b)).toEqual([]);
  });
});
