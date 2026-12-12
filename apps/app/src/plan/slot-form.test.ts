import { describe, expect, it } from 'vitest';
import { applyPlanEdit } from '@prato/domain';
import { buildSlot, emptySlotForm, nextGroupId, slotFieldFor, toSlotForm } from './slot-form';
import { syntheticContent } from '@/test/fake-plan';

const content = syntheticContent();

describe('slot form', () => {
  it('round-trips an existing slot through the domain unchanged', () => {
    for (const [i, s] of content.slots.entries()) {
      const { slot, notNumbers } = buildSlot(toSlotForm(s));
      expect(notNumbers).toEqual([]);
      const r = applyPlanEdit(content, { kind: 'slot', index: i, item: slot });
      expect(r.ok && r.value).toEqual(content);
    }
  });

  it('accepts a decimal comma and flags text that is not a number', () => {
    const f = emptySlotForm();
    f.exchanges = [
      { groupId: 'proteina', portions: '1,25' },
      { groupId: 'cereais', portions: 'dois' },
    ];
    f.targets.kcal.min = 'x';
    const built = buildSlot(f);
    expect(built.slot.exchanges[0]?.portions).toBe(1.25);
    expect(built.notNumbers).toEqual(['exchanges.1.portions', 'targets.kcal.min']);
  });

  it('builds day types and omits empty targets and notes', () => {
    const f = emptySlotForm();
    f.training = false;
    const { slot } = buildSlot(f);
    expect(slot).toEqual({ kind: 'lunch', dayTypes: ['rest'], exchanges: [] });
  });

  it('maps issue paths of the edited slot to fields, and others to null', () => {
    const at = slotFieldFor(2);
    expect(at('slots[2]')).toBe('kind');
    expect(at('slots[2].dayTypes[1]')).toBe('dayTypes');
    expect(at('slots[2].exchanges[0].portions')).toBe('exchanges.0.portions');
    expect(at('slots[2].exchanges')).toBe('exchanges');
    expect(at('slots[2].targets.kcal')).toBe('targets.kcal.min');
    expect(at('slots[2].targets.fatG.max')).toBe('targets.fatG.max');
    expect(at('slots[3].kind')).toBeNull();
    expect(at('groups[0].id')).toBeNull();
  });

  it('picks the first unused group', () => {
    expect(nextGroupId(['a', 'b'], [{ groupId: 'a', portions: '1' }])).toBe('b');
    expect(nextGroupId(['a'], [{ groupId: 'a', portions: '1' }])).toBe('');
  });
});
