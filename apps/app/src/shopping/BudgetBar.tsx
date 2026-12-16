/**
 * Weekly budget bar (spec 064c). The text carries all meaning; the bar is decoration
 * (`aria-hidden`). One neutral fill and one `info` icon for every status: never a warning colour,
 * never advice about eating or buying less (docs/safety.md).
 */
import { Link } from '@tanstack/react-router';
import { Info } from 'lucide-react';
import { t } from '@/i18n';
import type { BudgetState, EstimateMoney } from './estimate-api';
import { formatEuros, formatRange } from './format-money';

const e = (key: string, vars?: Record<string, string | number>) =>
  t(`screens.shopping.${key}` as Parameters<typeof t>[0], vars);

export interface BudgetBarProps {
  budgetCents: number | null;
  /** The reference store's estimate, or null when no store can be estimated. */
  reference: (EstimateMoney & { missing: number }) | null;
  budget: { status: BudgetState; over: EstimateMoney | null } | null;
}

const pct = (n: number): number => Math.max(0, Math.min(100, n * 100));

export function BudgetBar({ budgetCents, reference, budget }: BudgetBarProps) {
  if (budgetCents === null) {
    return (
      <Link
        to="/compras/lojas"
        className="flex min-h-11 items-center font-semibold text-primary underline"
      >
        {e('budget.set')}
      </Link>
    );
  }
  const sentence = (() => {
    if (!budget || !reference) return null;
    switch (budget.status) {
      case 'over':
        return budget.over
          ? e('budget.over', { range: formatRange(budget.over.low, budget.over.high) })
          : null;
      case 'near':
        return e('budget.near');
      case 'withinSoFar':
        return e(reference.missing === 1 ? 'budget.withinSoFar.one' : 'budget.withinSoFar.other', {
          n: reference.missing,
        });
      case 'within':
        return e('budget.within');
    }
  })();
  return (
    <div className="flex flex-col gap-2">
      <p className="font-semibold">{e('budget.label', { budget: formatEuros(budgetCents) })}</p>
      {reference ? (
        <div
          aria-hidden="true"
          data-testid="budget-bar"
          className="relative h-3 overflow-hidden rounded-full border border-line bg-surface"
        >
          <div
            className="absolute inset-y-0 left-0 bg-info-soft"
            style={{ width: `${String(pct(Math.min(reference.mid / budgetCents, 1)))}%` }}
          />
          <div
            className="absolute inset-y-0 border-x border-info bg-info/40"
            style={{
              left: `${String(pct(reference.low / budgetCents))}%`,
              width: `${String(Math.max(pct(reference.high / budgetCents) - pct(reference.low / budgetCents), 1))}%`,
            }}
          />
        </div>
      ) : null}
      {sentence ? (
        <p className="flex items-start gap-2">
          <Info aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-info" />
          <span>{sentence}</span>
        </p>
      ) : null}
    </div>
  );
}
