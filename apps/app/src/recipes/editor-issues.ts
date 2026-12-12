/**
 * Where a recipe issue is shown and what it says (spec 026c AC8, AC10). Pure and total: any
 * issue, status or code maps to a field, a catalog key or the generic form failure, and a raw
 * code or server text is never shown.
 */
import type { Issue } from '@prato/domain';
import { formatNumber } from './format.ts';
import type { MessageKey } from '@/i18n';
import type { RecipeSaveError } from './api.ts';
import type { UnitChoice } from './editor-form.ts';

/** `form` = no field (the form notice). Otherwise `name`, `servings`, `meals`, `totalMinutes`, `activeMinutes`, `effort`, `protein`, `ing:{key}:{name|qty|unit|gramsEach|contains}`, `notes`, `source.label`, `source.url`, `step:{id}`. */
export type FieldId = string;

export interface IssueMaps {
  ingredientRow: readonly string[];
  /** Unit choice of each `ingredientRow` entry: decides where `notConvertible` lands. */
  ingredientUnit: readonly UnitChoice[];
  stepRow: readonly string[];
  /** Step id of each Bimby step in the document (026g). */
  bimbyStepRow: readonly string[];
  /** Where the "add at least one" issues land. */
  firstIngredient: string | undefined;
  firstStep: string | undefined;
  firstBimbyStep: string | undefined;
}

export interface IssueMessage {
  key: MessageKey;
  params?: Record<string, string>;
}

const ROOT = new Set([
  'name',
  'servings',
  'meals',
  'totalMinutes',
  'activeMinutes',
  'effort',
  'protein',
  'notes',
  'source.label',
  'source.url',
  'bimby.totalMinutes',
  'bimby.activeMinutes',
]);
const ING = /^ingredients\[(\d+)\]\.(name|qty|unit|contains|foodId|gramsEach)(?:\[\d+\])?$/;
const STEP = /^steps\[(\d+)\]$/;
const BSTEP = /^bimby\.steps\[(\d+)\]$/;
const MEAL_ITEM = /^meals\[\d+\]$/;

export function issueTarget(issue: Issue, maps: IssueMaps): FieldId {
  const { path } = issue;
  if (ROOT.has(path)) return path;
  if (MEAL_ITEM.test(path)) return 'meals';
  if (path === 'ingredients')
    return maps.firstIngredient ? `ing:${maps.firstIngredient}:name` : 'form';
  if (path === 'steps') return maps.firstStep ? `step:${maps.firstStep}` : 'form';
  const ing = ING.exec(path);
  if (ing) {
    const key = maps.ingredientRow[Number(ing[1])];
    if (key === undefined) return 'form';
    if (ing[2] === 'unit' && issue.code === 'notConvertible') {
      return `ing:${key}:${maps.ingredientUnit[Number(ing[1])] === 'unit' ? 'gramsEach' : 'unit'}`;
    }
    return `ing:${key}:${ing[2] === 'foodId' ? 'name' : (ing[2] ?? '')}`;
  }
  if (path === 'bimby.steps') return maps.firstBimbyStep ? `bstep:${maps.firstBimbyStep}` : 'form';
  const bstep = BSTEP.exec(path);
  if (bstep) {
    const id = maps.bimbyStepRow[Number(bstep[1])];
    return id === undefined ? 'form' : `bstep:${id}`;
  }
  const step = STEP.exec(path);
  if (step) {
    const id = maps.stepRow[Number(step[1])];
    return id === undefined ? 'form' : `step:${id}`;
  }
  return 'form';
}

const fieldOf = (target: FieldId): string => {
  if (target.startsWith('step:') || target.startsWith('bstep:')) return 'step';
  if (target.startsWith('bimby.')) return target.slice(6);
  if (target.startsWith('ing:')) return target.split(':')[2] ?? '';
  return target;
};

const fmt = (n: number | undefined): string => (n === undefined ? '' : formatNumber(n));
const ISSUES = 'screens.recipes.editor.issues.';

/** `null` = nothing sensible to say next to a field: the caller shows the form notice. */
export function issueMessage(issue: Issue, target: FieldId): IssueMessage | null {
  const field = fieldOf(target);
  const p = issue.params ?? {};
  const max = { max: fmt(p.max) };
  const isNumber = ['servings', 'totalMinutes', 'activeMinutes', 'qty', 'gramsEach'].includes(
    field,
  );
  const isText =
    ['name', 'step', 'notes', 'source.label'].includes(field) ||
    (target.startsWith('ing:') && field === 'name');
  const isChoice = field === 'effort' || field === 'protein';

  switch (issue.code) {
    case 'blank':
      if (field === 'contains') return { key: `${ISSUES}blankContains` as MessageKey };
      return isText ? { key: `${ISSUES}required` as MessageKey } : null;
    case 'badShape':
      if (isChoice) return { key: `${ISSUES}choose` as MessageKey };
      return isText || isNumber ? { key: `${ISSUES}required` as MessageKey } : null;
    case 'tooLong':
      return isText || field === 'source.url'
        ? { key: `${ISSUES}tooLong` as MessageKey, params: max }
        : null;
    case 'badUrl':
      return field === 'source.url' ? { key: `${ISSUES}badUrl` as MessageKey } : null;
    case 'badText':
      return isText ? { key: `${ISSUES}badText` as MessageKey } : null;
    case 'notFinite':
      return isNumber ? { key: `${ISSUES}notFinite` as MessageKey } : null;
    case 'outOfBounds':
      if (field === 'servings' || field === 'totalMinutes' || field === 'activeMinutes') {
        return {
          key: `${ISSUES}intRange` as MessageKey,
          params: { min: fmt(p.min), max: fmt(p.max) },
        };
      }
      if (field === 'gramsEach') {
        return {
          key: `${ISSUES}gramsEachRange` as MessageKey,
          params: { min: fmt(p.min), max: fmt(p.max) },
        };
      }
      if (field === 'qty') {
        return p.min === undefined
          ? { key: `${ISSUES}qtyMax` as MessageKey, params: max }
          : { key: `${ISSUES}qtyRange` as MessageKey, params: max };
      }
      if (issue.path === 'ingredients') return { key: `${ISSUES}addIngredient` as MessageKey };
      if (issue.path === 'steps' || issue.path === 'bimby.steps') {
        return { key: `${ISSUES}addStep` as MessageKey };
      }
      return null;
    case 'tooMany':
      if (issue.path === 'ingredients') {
        return { key: `${ISSUES}tooManyIngredients` as MessageKey, params: max };
      }
      return issue.path === 'steps' || issue.path === 'bimby.steps'
        ? { key: `${ISSUES}tooManySteps` as MessageKey, params: max }
        : null;
    case 'badStep':
      return field === 'qty' ? { key: `${ISSUES}badStep` as MessageKey } : null;
    case 'noMeal':
      return field === 'meals' ? { key: `${ISSUES}noMeal` as MessageKey } : null;
    case 'activeOverTotal':
      return field === 'activeMinutes' ? { key: `${ISSUES}activeOverTotal` as MessageKey } : null;
    case 'missingContains':
      return field === 'contains' ? { key: `${ISSUES}missingContains` as MessageKey } : null;
    case 'unknownFoodId':
      return field === 'name' && target.startsWith('ing:')
        ? { key: `${ISSUES}unknownFood` as MessageKey }
        : null;
    case 'notConvertible':
      if (field === 'gramsEach') return { key: `${ISSUES}notConvertibleEach` as MessageKey };
      return field === 'unit' ? { key: `${ISSUES}notConvertible` as MessageKey } : null;
    default:
      return null;
  }
}

export type SaveFailure =
  | { kind: 'issues'; issues: Issue[] }
  | { kind: 'field'; field: FieldId; key: MessageKey }
  | { kind: 'form'; key: MessageKey }
  | { kind: 'session' }
  | { kind: 'stale' }
  | { kind: 'gone'; restorable: boolean };

const E = 'screens.recipes.editor.errors.';

export function saveFailure(error: RecipeSaveError): SaveFailure {
  const generic: SaveFailure = { kind: 'form', key: `${E}failed` as MessageKey };
  if (error === 'network') return generic;
  if (error.status === 401) return { kind: 'session' };
  if (error.status === 400 && error.code === 'INVALID_RECIPE' && error.issues?.length) {
    return { kind: 'issues', issues: error.issues };
  }
  if (error.status === 409 && error.code === 'RECIPE_STALE') return { kind: 'stale' };
  if (error.status === 409 && error.code === 'RECIPE_ARCHIVED') {
    return { kind: 'gone', restorable: true };
  }
  if (error.status === 404) return { kind: 'gone', restorable: false };
  if (error.status === 409 && error.code === 'RECIPE_NAME_TAKEN') {
    return { kind: 'field', field: 'name', key: `${E}nameTaken` as MessageKey };
  }
  if (error.status === 409 && error.code === 'RECIPE_LIMIT') {
    return { kind: 'form', key: `${E}limit` as MessageKey };
  }
  if (error.status === 413) return { kind: 'form', key: `${E}tooBig` as MessageKey };
  return generic;
}

export type LifecycleFailure =
  { kind: 'session' } | { kind: 'gone' } | { kind: 'notice'; key: MessageKey };

const R = 'screens.recipes.';

/** What a failed remove or restore says (spec 026d AC6). Total: never a raw code or server text. */
export function lifecycleFailure(
  action: 'archive' | 'restore',
  error: RecipeSaveError,
): LifecycleFailure {
  const generic: LifecycleFailure = {
    kind: 'notice',
    key: (action === 'archive' ? `${R}removeFailed` : `${R}restoreFailed`) as MessageKey,
  };
  if (error === 'network') return generic;
  if (error.status === 401) return { kind: 'session' };
  if (error.status === 404) return { kind: 'gone' };
  if (action === 'restore' && error.status === 409) {
    if (error.code === 'RECIPE_NAME_TAKEN') {
      return { kind: 'notice', key: `${R}restoreNameTaken` as MessageKey };
    }
    if (error.code === 'RECIPE_LIMIT') return { kind: 'notice', key: `${E}limit` as MessageKey };
  }
  return generic;
}
