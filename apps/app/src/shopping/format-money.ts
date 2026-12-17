import { displayRange } from '@prato/domain';
import { t } from '@/i18n';

const formatters = new Map<number, Intl.NumberFormat>();
function number(value: number, digits: 0 | 2): string {
  let f = formatters.get(digits);
  if (!f) {
    f = new Intl.NumberFormat('pt-PT', {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    });
    formatters.set(digits, f);
  }
  return f.format(value);
}

/** "20 €" or "12,50 €": whole euros unless the cents matter. */
export function formatEuros(cents: number): string {
  return `${number(cents / 100, cents % 100 === 0 ? 0 : 2)} €`;
}

/**
 * A range for people, never an exact total (safety 5): rounded outward by `displayRange`, two
 * decimals under 10 € and whenever a bound is not a whole euro, else whole euros.
 */
export function formatRange(low: number, high: number): string {
  const r = displayRange(low, high);
  const values = 'approx' in r ? [r.approx] : [r.low, r.high];
  const digits = values.every((v) => v % 100 === 0) ? 0 : 2;
  if ('approx' in r)
    return t('screens.shopping.estimate.approx', { value: number(r.approx / 100, digits) });
  return t('screens.shopping.estimate.range', {
    low: number(r.low / 100, digits),
    high: number(r.high / 100, digits),
  });
}

export const formatList = (items: readonly string[]): string =>
  new Intl.ListFormat('pt-PT', { style: 'long', type: 'conjunction' }).format(items);
