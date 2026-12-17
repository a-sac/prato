/**
 * Maps the domain's issues to pt-PT messages on the editor's fields (spec 023e AC22). Issues carry
 * only a code, a path and numeric params, so the message always comes from the catalog; a raw code
 * or server text is never shown. Issues outside the edited part (or without usable params) become
 * one form-level notice.
 */
import type { PlanIssueCode } from '@prato/domain';
import { t } from '@/i18n';
import { formatNumber } from './format';

export interface IssueLike {
  code: PlanIssueCode;
  path: string;
  params?: Readonly<Record<string, number>> | undefined;
}

export interface MappedIssues<K extends string> {
  /** The first message per field. */
  fields: Partial<Record<K, string>>;
  /** At least one issue has no field: show the form notice. */
  form: boolean;
}

/** The message for one issue, or `null` when it has none to show on a field. */
export function issueMessage(
  issue: IssueLike,
  opts: { scale?: number; removingGroup?: boolean } = {},
): string | null {
  const { code, params } = issue;
  const scale = opts.scale ?? 1;
  switch (code) {
    case 'badSlug':
    case 'unknownKey':
      return null;
    case 'outOfBounds':
      return params?.min === undefined || params.max === undefined
        ? null
        : t('screens.plan.issues.outOfBounds', {
            min: formatNumber(params.min * scale),
            max: formatNumber(params.max * scale),
          });
    case 'tooMany':
    case 'tooLong':
      return params?.max === undefined
        ? null
        : t(`screens.plan.issues.${code}`, { max: formatNumber(params.max) });
    case 'unknownGroup':
      if (!opts.removingGroup) return t('screens.plan.issues.unknownGroup');
      return t(
        issue.path.startsWith('rules[')
          ? 'screens.plan.issues.unknownGroupRemovingRule'
          : 'screens.plan.issues.unknownGroupRemoving',
      );
    default:
      return t(`screens.plan.issues.${code}`);
  }
}

/**
 * `fieldFor` maps a content path to a field of the edited part (or `null` outside it).
 * `scaleFor` gives the display scale of a field's numbers (e.g. 100 for a tolerance in percent).
 */
export function mapIssues<K extends string>(
  issues: readonly IssueLike[],
  fieldFor: (path: string) => K | null,
  scaleFor?: (field: K) => number,
): MappedIssues<K> {
  const fields: Partial<Record<K, string>> = {};
  let form = issues.length === 0;
  for (const issue of issues) {
    const field = fieldFor(issue.path);
    const message = field ? issueMessage(issue, scaleFor ? { scale: scaleFor(field) } : {}) : null;
    if (!field || message === null) form = true;
    else fields[field] ??= message;
  }
  return { fields, form };
}
