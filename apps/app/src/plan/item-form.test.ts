import { describe, expect, it } from 'vitest';
import { applyPlanEdit, EMPTY_PLAN, PLAN_BOUNDS } from '@prato/domain';
import { syntheticContent } from '@/test/fake-plan';
import { mapIssues } from './editor-issues';
import {
  buildGroup,
  buildRule,
  groupFieldFor,
  newGroupForm,
  newRuleForm,
  nextRuleId,
  ruleFieldFor,
  slugify,
  toGroupForm,
  toRuleForm,
  uniqueSlug,
} from './item-form';

describe('ids', () => {
  it('makes a slug without accents, and a fallback for an empty one', () => {
    expect(slugify('Hidratos de carbono: pão')).toBe('hidratos-de-carbono-pao');
    expect(slugify('???')).toBe('grupo');
    expect(slugify('a'.repeat(60))).toHaveLength(40);
  });
  it('keeps slugs unique within 40 characters', () => {
    expect(uniqueSlug('Fruta', ['fruta'])).toBe('fruta-2');
    expect(uniqueSlug('Fruta', ['fruta', 'fruta-2'])).toBe('fruta-3');
    const long = 'b'.repeat(40);
    const id = uniqueSlug(long, [long]);
    expect(id).toHaveLength(40);
    expect(id.endsWith('-2')).toBe(true);
  });
  it('picks the first unused rN', () => {
    expect(nextRuleId(syntheticContent().rules)).toBe('r2');
    expect(nextRuleId([])).toBe('r1');
    expect(
      nextRuleId([
        { kind: 'note', id: 'r1', text: 'a' },
        { kind: 'note', id: 'r3', text: 'b' },
      ]),
    ).toBe('r2');
  });
});

describe('group form', () => {
  it('round-trips an existing group through the domain unchanged', () => {
    const c = syntheticContent();
    const g = c.groups[1];
    if (!g) throw new Error('fixture');
    const { group } = buildGroup(toGroupForm(g), g.id);
    const r = applyPlanEdit(c, { kind: 'group', index: 1, item: group });
    expect(r.ok && r.value).toEqual(c);
  });
  it('reports a grams field that is not a number and accepts the decimal comma', () => {
    const f = newGroupForm();
    f.rows[0] = { key: 0, food: 'Arroz', grams: '1,5', measure: '' };
    expect(buildGroup(f, 'x').group.equivalents[0]?.grams).toBe(1.5);
    f.rows[0] = { key: 0, food: 'Arroz', grams: 'abc', measure: ' ' };
    const b = buildGroup(f, 'x');
    expect(b.notNumbers).toEqual(['rows.0.grams']);
    expect(b.group.equivalents[0]).not.toHaveProperty('measure');
  });
  it('maps issue paths of the edited group to fields', () => {
    expect(groupFieldFor('groups[2].name', 2)).toBe('name');
    expect(groupFieldFor('groups[2].id', 2)).toBe('name');
    expect(groupFieldFor('groups[2].equivalents', 2)).toBe('rows');
    expect(groupFieldFor('groups[2].equivalents[1].grams', 2)).toBe('rows.1.grams');
    expect(groupFieldFor('groups[3].name', 2)).toBeNull();
    expect(groupFieldFor('groups', 2)).toBe('name');
    expect(groupFieldFor('slots[0].exchanges[0].groupId', 2)).toBeNull();
  });
  it('appends a new group the domain accepts', () => {
    const f = newGroupForm();
    f.name = 'Fruta';
    f.rows[0] = { key: 0, food: 'Maçã', grams: '120', measure: '1 unidade' };
    const r = applyPlanEdit(EMPTY_PLAN, {
      kind: 'group',
      index: null,
      item: buildGroup(f, 'fruta').group,
    });
    expect(r.ok).toBe(true);
  });
});

describe('rule form', () => {
  it('round-trips existing rules', () => {
    const c = syntheticContent({
      rules: [
        { kind: 'note', id: 'r1', text: 'Beber água' },
        {
          kind: 'count',
          id: 'r2',
          subject: { type: 'tag', id: 'peixe' },
          per: 'week',
          min: 2,
          text: 'Peixe',
        },
      ],
    });
    for (const [i, r] of c.rules.entries()) {
      const { rule } = buildRule(toRuleForm(r), r.id);
      const out = applyPlanEdit(c, { kind: 'rule', index: i, item: rule });
      expect(out.ok && out.value).toEqual(c);
    }
  });
  it('wants whole numbers for the bounds', () => {
    const f = { ...newRuleForm('proteina'), min: '1,5', max: '3', text: 'x' };
    const b = buildRule(f, 'r2');
    expect(b.notWhole).toEqual(['min']);
    expect(b.rule).toMatchObject({ max: 3 });
  });
  it('maps issue paths to fields', () => {
    expect(ruleFieldFor('rules[1]', 1)).toBe('min');
    expect(ruleFieldFor('rules[1].subject.id', 1)).toBe('subject');
    expect(ruleFieldFor('rules[1].text', 1)).toBe('text');
    expect(ruleFieldFor('rules[0].text', 1)).toBeNull();
    expect(ruleFieldFor('rules', 1)).toBe('text');
    expect(ruleFieldFor('rules[1].id', 1)).toBeNull();
  });
});

describe('list caps', () => {
  it('shows tooMany for a 21st group on the name field', () => {
    const groups = Array.from({ length: PLAN_BOUNDS.maxGroups }, (_, i) => ({
      id: `g${String(i)}`,
      name: `Grupo ${String(i)}`,
      equivalents: [{ food: 'Arroz', grams: 50 }],
    }));
    const r = applyPlanEdit(syntheticContent({ groups, slots: [], rules: [] }), {
      kind: 'group',
      index: null,
      item: { id: 'extra', name: 'Extra', equivalents: [{ food: 'Pão', grams: 30 }] },
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    const m = mapIssues(r.issues ?? [], (p) => groupFieldFor(p, groups.length));
    expect(m.form).toBe(false);
    expect(m.fields.name).toBe('Chegaste ao máximo de 20.');
  });
  it('shows tooMany for a 41st rule on the text field', () => {
    const rules = Array.from({ length: PLAN_BOUNDS.maxRules }, (_, i) => ({
      kind: 'note' as const,
      id: `r${String(i)}`,
      text: 'Nota',
    }));
    const r = applyPlanEdit(syntheticContent({ rules }), {
      kind: 'rule',
      index: null,
      item: buildRule({ ...newRuleForm(''), kind: 'note', text: 'Mais uma' }, 'extra').rule,
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    const m = mapIssues(r.issues ?? [], (p) => ruleFieldFor(p, rules.length));
    expect(m.form).toBe(false);
    expect(m.fields.text).toBe('Chegaste ao máximo de 40.');
  });
});
