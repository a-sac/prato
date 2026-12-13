import type { MacroKey, Target } from '@prato/domain';
import { t } from '@/i18n';
import { formatTarget } from '@/plan/format';
import type { DayTargetsView, EstimateView, PlanTargetsView } from './api';

type Key = 'kcal' | 'proteinG';

const badge = (source: Target['source']) => t(`screens.body.targets.source.${source}`);

function Row({
  label,
  target,
  macro,
  note,
}: {
  label: string;
  target: Target | null;
  macro: MacroKey;
  note?: string | null;
}) {
  return (
    <li className="flex flex-col gap-0.5">
      <span className="text-sm text-ink-muted">{label}</span>
      {target ? (
        <span className="flex flex-wrap items-center gap-2">
          <span className="font-semibold">{formatTarget(target, macro)}</span>
          <span className="rounded-input border border-line px-2 text-sm">
            {badge(target.source)}
          </span>
        </span>
      ) : (
        <span>{t('screens.body.targets.none')}</span>
      )}
      {note ? <span className="text-sm text-ink-muted">{note}</span> : null}
    </li>
  );
}

function Macro({
  macro,
  plan,
  estimate,
}: {
  macro: Key;
  plan: DayTargetsView;
  estimate: Target | null;
}) {
  const pair = plan[macro];
  return (
    <div className="flex flex-col gap-2">
      <h4 className="font-semibold">{t(`screens.body.targets.${macro}`)}</h4>
      <ul className="flex flex-col gap-2">
        <Row label={t('screens.body.targets.plan')} target={pair.plan} macro={macro} />
        <Row
          label={t('screens.body.targets.derived')}
          target={pair.derived}
          macro={macro}
          note={
            pair.derived
              ? t(`screens.body.targets.${pair.derivedPartial ? 'derivedPartial' : 'derivedHint'}`)
              : null
          }
        />
        <Row label={t('screens.body.targets.estimate')} target={estimate} macro={macro} />
      </ul>
    </div>
  );
}

/**
 * The plan's own daily targets, the ones derived from its portions (025a) and the estimate, side by
 * side for each day type (spec 025b2). Each value carries its source badge; derived and estimated
 * values are ranges. Nothing is compared or judged: the dietitian's plan is the reference.
 */
export function TargetsCard({
  targets,
  estimate,
}: {
  targets: PlanTargetsView;
  estimate: EstimateView;
}) {
  const est = estimate.status === 'ok' ? estimate.estimate.daily : null;
  return (
    <section
      aria-labelledby="alvos-titulo"
      className="flex flex-col gap-3 rounded-input border border-line bg-surface p-3"
    >
      <h2 id="alvos-titulo" className="text-xl">
        {t('screens.body.targets.title')}
      </h2>
      {targets.plan ? (
        (['rest', 'training'] as const)
          .filter(
            (d) =>
              d === 'rest' || targets.days.training !== undefined || est?.training !== undefined,
          )
          .map((d) => {
            // A training day without its own plan targets uses the rest-day ones (020
            // `dailyTargetsFor`); the same for an estimate without training sessions.
            const plan =
              d === 'training' ? (targets.days.training ?? targets.days.rest) : targets.days.rest;
            const e = (d === 'training' ? (est?.training ?? est?.rest) : est?.rest) ?? null;
            return (
              <div key={d} className="flex flex-col gap-3">
                <h3 className="text-lg font-semibold">{t(`screens.body.estimates.card.${d}`)}</h3>
                <Macro macro="kcal" plan={plan} estimate={e?.kcal ?? null} />
                <Macro macro="proteinG" plan={plan} estimate={e?.proteinG ?? null} />
              </div>
            );
          })
      ) : (
        <p>{t('screens.body.targets.noPlan')}</p>
      )}
      <p className="text-sm text-ink-muted">{t('screens.body.targets.footer')}</p>
    </section>
  );
}
