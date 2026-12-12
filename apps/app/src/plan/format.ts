/** Display helpers for the plan review screen (spec 023c). Labels come from the pt-PT catalog. */
import { MACRO_KEYS, toDigestLine, toDraftDaily, toDraftSlot } from '@prato/domain';
import type {
  DraftMacroTargets,
  FieldValue,
  MacroKey,
  PlanRulesContent,
  PlanSource,
  Target,
} from '@prato/domain';
import { t } from '@/i18n';

const number = new Intl.NumberFormat('pt-PT', { maximumFractionDigits: 2 });
const longDate = new Intl.DateTimeFormat('pt-PT', { timeZone: 'Europe/Lisbon', dateStyle: 'long' });
const longDay = new Intl.DateTimeFormat('pt-PT', { timeZone: 'UTC', dateStyle: 'long' });

export const formatNumber = (n: number): string => number.format(n);

/** An instant as a pt-PT long date in Europe/Lisbon; unparsable input gives an empty string. */
export function formatInstant(iso: string): string {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? '' : longDate.format(ms);
}

/** A calendar day (`YYYY-MM-DD`) as a pt-PT long date; anything else gives an empty string. */
export function formatDay(day: string): string {
  const ms = /^\d{4}-\d{2}-\d{2}$/.test(day) ? Date.parse(`${day}T00:00:00Z`) : Number.NaN;
  return Number.isNaN(ms) ? '' : longDay.format(ms);
}

export function sourceLabel(source: PlanSource): string {
  return t(`screens.plan.source.${source}`);
}

/** Any target not printed in the plan (ADR-037; `derived` included, PR 99). */
export const isEstimate = (target: Target): boolean => target.source !== 'dietitian';

/** "1800–2000 kcal", or "2000 kcal" for a point value. */
export function formatTarget(target: Target, macro: MacroKey): string {
  const unit = t(macro === 'kcal' ? 'screens.plan.diff.units.kcal' : 'screens.plan.diff.units.g');
  const value =
    target.min === target.max
      ? formatNumber(target.min)
      : t('screens.plan.diff.range', {
          min: formatNumber(target.min),
          max: formatNumber(target.max),
        });
  return t('screens.plan.diff.valueUnit', { value, unit });
}

/**
 * How many targets (daily and per slot) are estimates. The domain's draft projection is the single
 * source of the marker (ADR-075/077): every target whose source is not `dietitian` is `estimated`.
 */
export function countEstimates(content: PlanRulesContent): number {
  const count = (m: DraftMacroTargets | undefined) =>
    m ? MACRO_KEYS.filter((k) => m[k]?.estimated === true).length : 0;
  const daily = toDraftDaily(content.daily);
  return (
    count(daily.rest) +
    count(daily.training) +
    content.slots.reduce((n, s) => n + count(toDraftSlot(s).targets), 0)
  );
}

export interface Val {
  text: string;
  estimate: boolean;
}

/** A diff leaf as text. `macro` types a `Target`; `names` resolves group ids. */
export function formatValue(
  v: FieldValue,
  opts: { macro?: MacroKey; field?: string; names: ReadonlyMap<string, string> },
): Val {
  if (v === null) return { text: t('screens.plan.diff.none'), estimate: false };
  if (typeof v === 'number') return { text: formatNumber(v), estimate: false };
  if (typeof v === 'string') {
    if (opts.field === 'per') {
      return {
        text: t(v === 'week' ? 'screens.plan.diff.perWeek' : 'screens.plan.diff.perDay'),
        estimate: false,
      };
    }
    return { text: toDigestLine(v), estimate: false };
  }
  if ('min' in v) {
    return {
      text: opts.macro
        ? formatTarget(v, opts.macro)
        : t('screens.plan.diff.range', { min: formatNumber(v.min), max: formatNumber(v.max) }),
      estimate: isEstimate(v),
    };
  }
  if ('grams' in v) {
    const grams = formatNumber(v.grams);
    return {
      text:
        v.measure === null
          ? t('screens.plan.diff.gramsValue', { n: grams })
          : t('screens.plan.diff.gramsMeasure', { n: grams, measure: toDigestLine(v.measure) }),
      estimate: false,
    };
  }
  return {
    text:
      v.type === 'group'
        ? (opts.names.get(v.id) ?? v.id)
        : t('screens.plan.diff.subjectTag', { id: v.id }),
    estimate: false,
  };
}
