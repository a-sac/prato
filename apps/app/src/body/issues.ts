import { t } from '@/i18n';
import type { ApiIssue } from './api';

/** The pt-PT line for one issue. Codes, paths and numbers only: server text is never shown. */
export function issueMessage(i: ApiIssue): string {
  const p = i.params ?? {};
  switch (i.code) {
    case 'outOfBounds':
      return p.min !== undefined && p.max !== undefined
        ? t('screens.body.errors.range', { min: decimal(p.min), max: decimal(p.max) })
        : t('screens.body.errors.choice');
    case 'badStep':
      return p.step !== undefined
        ? t('screens.body.errors.step', { step: decimal(p.step) })
        : t('screens.body.errors.number');
    case 'notFinite':
    case 'badShape':
      return t('screens.body.errors.number');
    case 'badDate':
      return t('screens.body.errors.date');
    case 'futureDate':
      return t('screens.body.errors.futureDate');
    case 'emptyMeasurement':
      return t('screens.body.errors.empty');
    case 'tooMany':
      return t('screens.body.errors.tooMany');
    case 'inconsistent':
      return t('screens.body.errors.inconsistent');
    default:
      return t('screens.body.errors.generic');
  }
}

/** The first message whose path is `path` or starts with `path.`/`path[`. */
export function errorFor(issues: readonly ApiIssue[], path: string): string | undefined {
  const hit = issues.find(
    (i) => i.path === path || i.path.startsWith(`${path}.`) || i.path.startsWith(`${path}[`),
  );
  return hit ? issueMessage(hit) : undefined;
}

/** Decimal input: a comma is accepted; blank is absent, anything unreadable is NaN. */
export function parseDecimal(raw: string): number | undefined {
  const s = raw.trim().replace(',', '.');
  if (s === '') return undefined;
  return /^\d+(\.\d+)?$/.test(s) ? Number(s) : Number.NaN;
}

/** A number the pt-PT way: decimal comma. */
export const decimal = (n: number): string => String(n).replace('.', ',');
