import { describe, expect, it } from 'vitest';
import { toDraftDaily } from '@prato/domain';
import {
  buildDaily,
  buildGeneral,
  generalFieldFor,
  metasFieldFor,
  parseNumber,
  toGeneralForm,
  toMetasForm,
  withTraining,
} from './editor-form';
import { dietitian, estimate, syntheticContent } from '@/test/fake-plan';

describe('parseNumber', () => {
  it.each([
    ['', undefined],
    ['  ', undefined],
    ['250', 250],
    ['1,5', 1.5],
    ['1.25', 1.25],
    ['-3', -3],
    ['abc', null],
    ['1e3', null],
    ['1,2,3', null],
  ])('%j -> %s', (text, out) => {
    expect(parseNumber(text)).toBe(out);
  });
});

describe('daily form', () => {
  const daily = {
    rest: { kcal: dietitian(1800, 2000), proteinG: dietitian(100), fibreG: estimate(20, 30) },
  };

  it('round trips the content through the form', () => {
    const c = syntheticContent({ daily });
    const form = toMetasForm(toDraftDaily(c.daily));
    expect(form.rest.proteinG).toEqual({ min: '100', max: '', estimated: false });
    expect(form.rest.fibreG.estimated).toBe(true);
    expect(buildDaily(form)).toEqual({ daily: toDraftDaily(c.daily), notNumbers: [] });
  });

  it('builds a point target from one value, a range from two, nothing from none', () => {
    const form = toMetasForm({ rest: {} });
    form.rest.kcal = { min: '', max: '2000,5', estimated: false };
    form.rest.fatG = { min: '60', max: '70', estimated: true };
    expect(buildDaily(form).daily).toEqual({
      rest: { kcal: { min: 2000.5, max: 2000.5 }, fatG: { min: 60, max: 70, estimated: true } },
    });
  });

  it('lists the fields that are not numbers', () => {
    const form = toMetasForm({ rest: {} });
    form.rest.kcal.min = 'x';
    const t = withTraining(form, true);
    if (t.training) t.training.carbsG.max = '1..2';
    expect(buildDaily(t).notNumbers).toEqual([
      'rest.kcal.min',
      'training.kcal.min',
      'training.carbsG.max',
    ]);
  });

  it('copies the rest values into a new training block and drops it again', () => {
    const form = toMetasForm(toDraftDaily({ rest: { kcal: dietitian(2000) } }));
    const on = withTraining(form, true);
    expect(on.training?.kcal.min).toBe('2000');
    if (on.training) on.training.kcal.min = '2500';
    expect(on.rest.kcal.min).toBe('2000');
    expect(buildDaily(withTraining(on, false)).daily.training).toBeUndefined();
  });

  it('maps content paths to fields', () => {
    expect(metasFieldFor('daily.rest.kcal.max')).toBe('rest.kcal.max');
    expect(metasFieldFor('daily.training.fatG')).toBe('training.fatG.min');
    expect(metasFieldFor('daily.rest')).toBeNull();
    expect(metasFieldFor('slots[0].kind')).toBeNull();
  });
});

describe('general form', () => {
  it('shows the tolerance as a percentage and sends a fraction', () => {
    const form = toGeneralForm({ tolerance: { pct: 0.075 }, notes: 'a\nb' });
    expect(form).toEqual({ tolerance: '7,5', notes: 'a\nb' });
    expect(buildGeneral(form)).toEqual({ tolerancePct: 0.075, notes: 'a\nb', notNumbers: [] });
  });

  it('sends null for empty fields and flags a non-number', () => {
    expect(buildGeneral({ tolerance: '', notes: '  ' })).toEqual({
      tolerancePct: null,
      notes: null,
      notNumbers: [],
    });
    expect(buildGeneral({ tolerance: 'x', notes: '' }).notNumbers).toEqual(['tolerance']);
  });

  it('maps paths', () => {
    expect(generalFieldFor('tolerance.pct')).toBe('tolerance');
    expect(generalFieldFor('notes')).toBe('notes');
    expect(generalFieldFor('rules[0]')).toBeNull();
  });
});
