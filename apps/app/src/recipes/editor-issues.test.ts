import { RECIPE_ERROR_CODES } from '@prato/domain';
import type { Issue } from '@prato/domain';
import { describe, expect, it } from 'vitest';
import { t } from '@/i18n';
import { issueMessage, issueTarget, lifecycleFailure, saveFailure } from './editor-issues.ts';
import type { IssueMaps } from './editor-issues.ts';

const maps: IssueMaps = {
  ingredientRow: ['i1', 'i3'],
  ingredientUnit: ['unit', 'ml'],
  stepRow: ['s2'],
  firstIngredient: 'i1',
  firstStep: 's1',
  bimbyStepRow: ['b2'],
  firstBimbyStep: 'b1',
};

const PATHS = [
  '', 'v', 'name', 'servings', 'meals', 'meals[0]', 'totalMinutes', 'activeMinutes', 'effort',
  'protein', 'tags', 'tags[0]', 'equipment[1]', 'ingredients', 'ingredients[0]',
  'ingredients[1].name', 'ingredients[1].qty', 'ingredients[1].unit', 'ingredients[1].key',
  'ingredients[1].contains', 'ingredients[1].contains[0]', 'ingredients[9].name', 'steps',
  'steps[0]', 'steps[4]', 'bimby.steps[0]', 'notes', 'source', 'source.label', 'source.url',
  'ingredients[0].gramsEach', 'ingredients[1].gramsEach', 'bimby', 'bimby.steps',
  'bimby.steps[1]', 'bimby.totalMinutes', 'bimby.activeMinutes',
]; // prettier-ignore

describe('issueTarget', () => {
  it('maps content indices back to row keys through the maps', () => {
    const at = (path: string) => issueTarget({ code: 'blank', path }, maps);
    expect(at('ingredients[1].contains')).toBe('ing:i3:contains');
    expect(at('ingredients[0].qty')).toBe('ing:i1:qty');
    expect(at('ingredients')).toBe('ing:i1:name');
    expect(at('steps')).toBe('step:s1');
    expect(at('steps[0]')).toBe('step:s2');
    expect(at('meals[1]')).toBe('meals');
    expect(at('ingredients[9].name')).toBe('form');
    expect(at('bimby.steps[0]')).toBe('bstep:b2');
    expect(at('bimby.steps[1]')).toBe('form');
    expect(at('tags[0]')).toBe('form');
  });
});

describe('issueMessage', () => {
  it('is total: a catalog message or null, never a raw code', () => {
    for (const code of RECIPE_ERROR_CODES) {
      for (const path of PATHS) {
        const issue: Issue = { code, path, params: { min: 1, max: 1500.5 } };
        const target = issueTarget(issue, maps);
        const m = issueMessage(issue, target);
        if (m === null) continue;
        const text = t(m.key, m.params);
        expect(text).not.toContain(code);
        expect(text).not.toMatch(/\{\w+\}/);
      }
    }
  });

  it('says the specified things', () => {
    const msg = (issue: Issue) => {
      const m = issueMessage(issue, issueTarget(issue, maps));
      return m ? t(m.key, m.params) : null;
    };
    expect(msg({ code: 'badShape', path: 'servings' })).toBe('Preenche este campo.');
    expect(msg({ code: 'badShape', path: 'effort' })).toBe('Escolhe uma opção.');
    expect(msg({ code: 'outOfBounds', path: 'servings', params: { min: 1, max: 50 } })).toBe(
      'Usa um número inteiro entre 1 e 50.',
    );
    expect(
      msg({ code: 'outOfBounds', path: 'ingredients[0].qty', params: { min: 0, max: 5000 } }),
    ).toBe('Usa uma quantidade maior que 0 e até 5000.');
    expect(msg({ code: 'outOfBounds', path: 'ingredients[0].qty', params: { max: 5000 } })).toBe(
      'Esta quantidade passa de 5000 g. Revê a quantidade ou a unidade.',
    );
    expect(msg({ code: 'outOfBounds', path: 'ingredients', params: { min: 1, max: 60 } })).toBe(
      'Adiciona pelo menos um ingrediente.',
    );
    expect(msg({ code: 'tooMany', path: 'steps', params: { max: 40 } })).toBe(
      'Usa no máximo 40 passos.',
    );
    expect(msg({ code: 'blank', path: 'ingredients[1].contains' })).toBe(
      'Escolhe pelo menos um alergénio ou «Não tem alergénios».',
    );
    expect(msg({ code: 'missingContains', path: 'ingredients[1].contains' })).toBe(
      'Indica se este ingrediente tem alergénios.',
    );
    expect(msg({ code: 'unknownFoodId', path: 'ingredients[0].foodId' })).toBe(
      'Este ingrediente já não está no catálogo. Volta a escrever o nome.',
    );
  });
});

describe('saveFailure', () => {
  it('maps every outcome', () => {
    const issues: Issue[] = [{ code: 'noMeal', path: 'meals' }];
    expect(saveFailure({ status: 400, code: 'INVALID_RECIPE', issues })).toEqual({
      kind: 'issues',
      issues,
    });
    expect(saveFailure({ status: 400, code: 'INVALID_RECIPE' })).toMatchObject({ kind: 'form' });
    expect(saveFailure({ status: 400, code: 'INVALID_BODY' })).toMatchObject({ kind: 'form' });
    expect(saveFailure({ status: 409, code: 'RECIPE_NAME_TAKEN' })).toMatchObject({
      kind: 'field',
      field: 'name',
    });
    expect(saveFailure({ status: 409, code: 'RECIPE_LIMIT' })).toMatchObject({
      kind: 'form',
      key: 'screens.recipes.editor.errors.limit',
    });
    expect(saveFailure({ status: 413 })).toMatchObject({
      kind: 'form',
      key: 'screens.recipes.editor.errors.tooBig',
    });
    expect(saveFailure({ status: 401 })).toEqual({ kind: 'session' });
    expect(saveFailure({ status: 409, code: 'RECIPE_STALE' })).toEqual({ kind: 'stale' });
    expect(saveFailure({ status: 409, code: 'RECIPE_ARCHIVED' })).toEqual({
      kind: 'gone',
      restorable: true,
    });
    expect(saveFailure({ status: 404 })).toEqual({ kind: 'gone', restorable: false });
    for (const e of ['network', { status: 500 }, { status: 201 }] as const) {
      expect(saveFailure(e)).toMatchObject({
        kind: 'form',
        key: 'screens.recipes.editor.errors.failed',
      });
    }
  });
});

describe('026e: unknownFoodId', () => {
  it('lands on the row name with its own message', () => {
    const issue: Issue = { code: 'unknownFoodId', path: 'ingredients[1].foodId' };
    const target = issueTarget(issue, maps);
    expect(target).toBe('ing:i3:name');
    const msg = issueMessage(issue, target);
    expect(msg?.key).toBe('screens.recipes.editor.issues.unknownFood');
    expect(issueTarget({ code: 'badShape', path: 'ingredients[0].gramsEach' }, maps)).toBe(
      'ing:i1:gramsEach',
    );
  });
});

describe('026f: details', () => {
  const run = (issue: Issue) => {
    const target = issueTarget(issue, maps);
    const m = issueMessage(issue, target);
    return { target, text: m ? t(m.key, m.params) : null };
  };

  it('lands notes and source on their fields', () => {
    expect(run({ code: 'tooLong', path: 'notes', params: { max: 1000 } })).toEqual({
      target: 'notes',
      text: 'Usa no máximo 1000 caracteres.',
    });
    expect(run({ code: 'badText', path: 'notes' }).target).toBe('notes');
    expect(run({ code: 'blank', path: 'source.label' })).toEqual({
      target: 'source.label',
      text: 'Preenche este campo.',
    });
    expect(run({ code: 'badUrl', path: 'source.url' })).toEqual({
      target: 'source.url',
      text: 'Usa um endereço que comece por https://.',
    });
    expect(run({ code: 'tooLong', path: 'source.url', params: { max: 300 } }).text).toBe(
      'Usa no máximo 300 caracteres.',
    );
    expect(run({ code: 'badShape', path: 'source' }).target).toBe('form');
  });

  it('gramsEach range and notConvertible by unit', () => {
    expect(
      run({ code: 'outOfBounds', path: 'ingredients[0].gramsEach', params: { min: 1, max: 2000 } }),
    ).toEqual({ target: 'ing:i1:gramsEach', text: 'Usa um peso entre 1 e 2000 g.' });
    expect(run({ code: 'notConvertible', path: 'ingredients[0].unit' })).toEqual({
      target: 'ing:i1:gramsEach',
      text: 'Não dá para converter esta quantidade em gramas. Indica o peso de cada unidade.',
    });
    expect(run({ code: 'notConvertible', path: 'ingredients[1].unit' })).toEqual({
      target: 'ing:i3:unit',
      text: 'Não dá para converter esta quantidade em gramas. Usa g.',
    });
  });

  it('notConvertible depends only on the row unit; equipment and tags items stay generic', () => {
    for (const unit of ['g', 'ml', 'unit', 'qb'] as const) {
      const target = issueTarget(
        { code: 'notConvertible', path: 'ingredients[0].unit' },
        { ...maps, ingredientUnit: [unit] },
      );
      expect(target).toBe(unit === 'unit' ? 'ing:i1:gramsEach' : 'ing:i1:unit');
    }
    expect(run({ code: 'unknownValue', path: 'equipment[0]' }).target).toBe('form');
    expect(run({ code: 'duplicate', path: 'tags[1]' }).target).toBe('form');
  });
});

describe('026d: lifecycleFailure', () => {
  const STATUSES = [0, 200, 204, 400, 401, 404, 409, 413, 500, 502];
  const CODES = [
    undefined,
    ...RECIPE_ERROR_CODES,
    'RECIPE_NAME_TAKEN',
    'RECIPE_LIMIT',
    'RECIPE_ARCHIVED',
    'junk',
  ];

  it('is total, never yields a raw code and resolves to catalog keys', () => {
    for (const action of ['archive', 'restore'] as const) {
      for (const status of STATUSES) {
        for (const code of CODES) {
          const f = lifecycleFailure(action, { status, code });
          if (f.kind === 'notice') expect(t(f.key)).not.toBe(f.key);
        }
      }
      expect(lifecycleFailure(action, 'network').kind).toBe('notice');
    }
  });

  it('maps the documented cases', () => {
    expect(lifecycleFailure('archive', { status: 500 })).toEqual({
      kind: 'notice',
      key: 'screens.recipes.removeFailed',
    });
    expect(lifecycleFailure('restore', { status: 200 })).toEqual({
      kind: 'notice',
      key: 'screens.recipes.restoreFailed',
    });
    expect(lifecycleFailure('restore', { status: 409, code: 'RECIPE_NAME_TAKEN' })).toEqual({
      kind: 'notice',
      key: 'screens.recipes.restoreNameTaken',
    });
    expect(lifecycleFailure('restore', { status: 409, code: 'RECIPE_LIMIT' })).toEqual({
      kind: 'notice',
      key: 'screens.recipes.editor.errors.limit',
    });
    expect(lifecycleFailure('archive', { status: 409, code: 'RECIPE_LIMIT' })).toMatchObject({
      key: 'screens.recipes.removeFailed',
    });
    expect(lifecycleFailure('archive', { status: 404 })).toEqual({ kind: 'gone' });
    expect(lifecycleFailure('restore', { status: 401 })).toEqual({ kind: 'session' });
  });

  it('saveFailure.gone.restorable iff 409 RECIPE_ARCHIVED', () => {
    for (const status of STATUSES) {
      for (const code of CODES) {
        const f = saveFailure({ status, code });
        if (f.kind === 'gone') {
          expect(f.restorable).toBe(status === 409 && code === 'RECIPE_ARCHIVED');
        }
      }
    }
  });
});

describe('026g: Bimby issues', () => {
  const run = (issue: Issue) => {
    const target = issueTarget(issue, maps);
    const m = issueMessage(issue, target);
    return { target, text: m ? t(m.key, m.params) : null };
  };

  it('lands bimby steps and times on their fields with the 026c messages', () => {
    expect(run({ code: 'blank', path: 'bimby.steps[0]' })).toEqual({
      target: 'bstep:b2',
      text: 'Preenche este campo.',
    });
    expect(run({ code: 'outOfBounds', path: 'bimby.steps', params: { min: 1, max: 40 } })).toEqual({
      target: 'bstep:b1',
      text: 'Escreve pelo menos um passo.',
    });
    expect(run({ code: 'tooMany', path: 'bimby.steps', params: { max: 40 } }).text).toBe(
      'Usa no máximo 40 passos.',
    );
    expect(
      run({ code: 'outOfBounds', path: 'bimby.totalMinutes', params: { min: 1, max: 1440 } }),
    ).toEqual({
      target: 'bimby.totalMinutes',
      text: 'Usa um número inteiro entre 1 e 1440.',
    });
    expect(run({ code: 'badShape', path: 'bimby.activeMinutes' })).toEqual({
      target: 'bimby.activeMinutes',
      text: 'Preenche este campo.',
    });
    expect(run({ code: 'activeOverTotal', path: 'bimby.activeMinutes' }).text).toBe(
      'O tempo de trabalho não pode ser maior do que o tempo total.',
    );
    expect(run({ code: 'badShape', path: 'bimby' }).target).toBe('form');
  });

  it('without steps in the form a bimby.steps issue falls back to the form notice', () => {
    const t0 = issueTarget(
      { code: 'outOfBounds', path: 'bimby.steps' },
      { ...maps, firstBimbyStep: undefined },
    );
    expect(t0).toBe('form');
  });
});
