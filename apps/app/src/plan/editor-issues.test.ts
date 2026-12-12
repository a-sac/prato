import { describe, expect, it } from 'vitest';
import { PLAN_ISSUE_CODES, PLAN_WARNING_CODES } from '@prato/domain';
import { t } from '@/i18n';
import { issueMessage, mapIssues } from './editor-issues';

const PARAMS = { min: 0, max: 5, step: 0.25 };

describe('issueMessage', () => {
  it.each(PLAN_ISSUE_CODES)('%s has a catalog message, never the raw code', (code) => {
    const m = issueMessage({ code, path: 'x', params: PARAMS });
    if (code === 'badSlug' || code === 'unknownKey') expect(m).toBeNull();
    else {
      expect(m).toBeTruthy();
      expect(m).not.toContain(code);
      expect(m).not.toMatch(/\{\w+\}/);
    }
  });

  it('has a message for every warning code', () => {
    for (const c of PLAN_WARNING_CODES) expect(t(`screens.plan.warnings.${c}`)).toBeTruthy();
  });

  it('formats bounds, scaled for a percentage', () => {
    expect(
      issueMessage(
        { code: 'outOfBounds', path: 'x', params: { min: 0, max: 0.25 } },
        { scale: 100 },
      ),
    ).toBe('Usa um valor entre 0 e 25.');
    expect(issueMessage({ code: 'tooLong', path: 'x', params: { max: 500 } })).toBe(
      'Usa no máximo 500 caracteres.',
    );
  });

  it('gives no field message when the params are missing', () => {
    expect(issueMessage({ code: 'outOfBounds', path: 'x' })).toBeNull();
    expect(issueMessage({ code: 'tooMany', path: 'x' })).toBeNull();
  });

  it('uses the removal wording for a group still in use', () => {
    expect(issueMessage({ code: 'unknownGroup', path: 'x' }, { removingGroup: true })).toBe(
      t('screens.plan.issues.unknownGroupRemoving'),
    );
    expect(
      issueMessage({ code: 'unknownGroup', path: 'rules[0].subject.id' }, { removingGroup: true }),
    ).toBe(t('screens.plan.issues.unknownGroupRemovingRule'));
  });
});

describe('mapIssues', () => {
  const fieldFor = (p: string) => (p === 'a' ? ('a' as const) : null);

  it('puts the first message on its field', () => {
    const r = mapIssues(
      [
        { code: 'blank', path: 'a' },
        { code: 'badShape', path: 'a' },
      ],
      fieldFor,
    );
    expect(r).toEqual({ fields: { a: t('screens.plan.issues.blank') }, form: false });
  });

  it('sends paths outside the part, form-only codes and an empty list to the form notice', () => {
    expect(mapIssues([{ code: 'blank', path: 'b' }], fieldFor).form).toBe(true);
    expect(mapIssues([{ code: 'badSlug', path: 'a' }], fieldFor)).toEqual({
      fields: {},
      form: true,
    });
    expect(mapIssues([], fieldFor).form).toBe(true);
  });
});
