import { daysBetween } from '@prato/domain';
import type { IsoDate, Target } from '@prato/domain';
import { Link } from '@tanstack/react-router';
import { SwitchField } from '@/components/form';
import { Notice } from '@/components/notice';
import { t } from '@/i18n';
import type { EstimateView } from './api';
import { decimal } from './issues';
import { shortDate } from './Trend';

const range = (tg: Target, key: 'kcal' | 'protein') =>
  t(key === 'kcal' ? 'screens.body.estimates.card.kcal' : 'screens.body.estimates.card.protein', {
    min: tg.min,
    max: tg.max,
  });

const bodyFatAge = (days: number) =>
  days === 0
    ? t('screens.body.estimates.card.bodyFatToday')
    : days === 1
      ? t('screens.body.estimates.card.bodyFatYesterday')
      : t('screens.body.estimates.card.bodyFat', { days });

function Day({ title, kcal, protein }: { title: string; kcal: Target; protein: Target }) {
  return (
    <div className="flex flex-col gap-0.5">
      <h3 className="font-semibold">{title}</h3>
      <p className="text-lg font-semibold">{range(kcal, 'kcal')}</p>
      <p>{range(protein, 'protein')}</p>
    </div>
  );
}

/**
 * The estimate as ranges only, labelled as an estimate with the dietitian-review switch (spec
 * 025b2, AC9 of 025b). Never a single number, never a verdict. Methods and flags are one tap away.
 */
export function EstimateCard({
  view,
  today,
  reviewPending,
  onReview,
}: {
  view: EstimateView;
  today: IsoDate;
  reviewPending: boolean;
  onReview: (confirmed: boolean) => void;
}) {
  return (
    <section
      aria-labelledby="estimativa-titulo"
      className="flex flex-col gap-3 rounded-input border border-line bg-surface p-3"
    >
      <h2 id="estimativa-titulo" className="text-xl">
        {t('screens.body.estimates.card.title')}
      </h2>
      {view.status === 'needsInput' ? (
        <>
          {view.missing.includes('profile') ? (
            <p>{t('screens.body.estimates.card.needsProfile')}</p>
          ) : null}
          {view.missing.includes('weight') ? (
            <p>
              <Link to="/eu/medicoes" className="font-semibold underline">
                {t('screens.body.estimates.card.needsWeight')}
              </Link>
            </p>
          ) : null}
        </>
      ) : null}
      {view.status === 'unavailable' ? (
        <Notice tone="info">{t('screens.body.estimates.card.unavailable')}</Notice>
      ) : null}
      {view.status === 'ok' ? (
        <>
          <p className="self-start rounded-input border border-line bg-info-soft px-2 py-1 text-sm font-semibold text-ink">
            {t('screens.body.estimates.card.label')}
          </p>
          <Day
            title={t('screens.body.estimates.card.rest')}
            kcal={view.estimate.daily.rest.kcal}
            protein={view.estimate.daily.rest.proteinG}
          />
          {view.estimate.daily.training ? (
            <Day
              title={t('screens.body.estimates.card.training')}
              kcal={view.estimate.daily.training.kcal}
              protein={view.estimate.daily.training.proteinG}
            />
          ) : null}
          <p className="text-sm text-ink-muted">
            {t('screens.body.estimates.card.basis', {
              weight: decimal(view.estimate.basis.weightKg),
              date: shortDate(view.estimate.basis.weightDate),
              age: Math.floor(view.estimate.basis.ageYears),
            })}
            {view.estimate.basis.bodyFatUsed
              ? ` ${bodyFatAge(Math.max(0, daysBetween(view.estimate.basis.bodyFatUsed.date, today)))}`
              : ''}
          </p>
          <details>
            <summary className="min-h-11 cursor-pointer py-2 font-semibold">
              {t('screens.body.estimates.card.methods')}
            </summary>
            <p className="text-sm">
              {t('screens.body.estimates.card.methodsBody', {
                methods: view.estimate.bmr.methods
                  .map((m) => t(`screens.body.estimates.card.method.${m}`))
                  .join(', '),
                low: decimal(view.estimate.basis.proteinGPerKg[0]),
                high: decimal(view.estimate.basis.proteinGPerKg[1]),
              })}
            </p>
            {view.estimate.flags.length > 0 ? (
              <ul className="mt-2 flex list-disc flex-col gap-1 pl-5 text-sm">
                {view.estimate.flags.map((f) => (
                  <li key={f}>{t(`screens.body.estimates.card.flags.${f}`)}</li>
                ))}
              </ul>
            ) : null}
          </details>
          <SwitchField
            label={t('screens.body.estimates.card.reviewed')}
            description={t('screens.body.estimates.card.reviewedHint')}
            checked={view.estimate.daily.rest.kcal.reviewStatus === 'confirmedByDietitian'}
            pending={reviewPending}
            onCheckedChange={onReview}
          />
        </>
      ) : null}
      <p className="text-sm text-ink-muted">{t('screens.body.disclaimer')}</p>
    </section>
  );
}
