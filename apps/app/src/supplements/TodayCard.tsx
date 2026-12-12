import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { Check, Minus } from 'lucide-react';
import { useId, useState } from 'react';
import type { LogStatus, TodayEntry } from '@prato/domain';
import { Notice } from '@/components/notice';
import { t } from '@/i18n';
import { useOnline } from '@/lib/use-online';
import { cn } from '@/lib/utils';
import { supplementsTodayKey } from './api';
import type { TodayView } from './api';
import { doseLabel, timingLabel } from './labels';
import { SourceBadge } from './SourceBadge';

const toggleClass =
  'inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-input border px-3 font-semibold aria-disabled:opacity-70';

/**
 * Hoje → "Suplementos" (spec 025g): shown only when today's list is non-empty. Two toggles per
 * item ("Tomei" / "Não tomei", `aria-pressed`; tapping the pressed one clears it). Records only:
 * no percentages, streaks or red states. A failed load hides the card (nothing else on Hoje
 * depends on it); offline, the toggles are disabled with a short note.
 */
export function SupplementsToday() {
  const queryClient = useQueryClient();
  const { supplements: api } = useRouter().options.context;
  const online = useOnline();
  const titleId = useId();
  const query = useQuery({
    queryKey: supplementsTodayKey,
    queryFn: () => api.today(),
    networkMode: 'always',
  });
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  const view = query.data;
  if (!view || view.entries.length === 0) return null;

  function press(entry: TodayEntry, which: LogStatus) {
    if (busy !== null || !online || !view) return;
    const next = entry.status === which ? null : which;
    setBusy(entry.id);
    setFailed(false);
    api
      .setLog(entry.id, view.date, next)
      .then((res) => {
        if (res.ok) {
          queryClient.setQueryData<TodayView>(supplementsTodayKey, (old) =>
            old
              ? {
                  ...old,
                  entries: old.entries.map((e) => (e.id === entry.id ? { ...e, status: next } : e)),
                }
              : old,
          );
        } else {
          setFailed(true);
          void queryClient.invalidateQueries({ queryKey: supplementsTodayKey });
        }
      })
      .catch(() => {
        setFailed(true);
      })
      .finally(() => {
        setBusy(null);
      });
  }

  const disabled = busy !== null || !online;
  const row = (e: TodayEntry) => (
    <li key={e.id} className="flex flex-col gap-2 rounded-input border border-line bg-surface p-3">
      <div className="min-w-0">
        <p className="font-semibold [overflow-wrap:anywhere]">{e.name}</p>
        <p className="text-sm text-ink-muted">
          {[e.dose ? doseLabel(e.dose) : null, timingLabel(e.timing)].filter(Boolean).join(' · ')}
        </p>
        <SourceBadge source={e.source} />
      </div>
      <div className="flex flex-wrap gap-2">
        {(['taken', 'skipped'] as const).map((which) => {
          const pressed = e.status === which;
          const Icon = which === 'taken' ? Check : Minus;
          return (
            <button
              key={which}
              type="button"
              aria-pressed={pressed}
              aria-disabled={disabled || undefined}
              aria-label={t(
                which === 'taken'
                  ? 'screens.supplements.today.takenFor'
                  : 'screens.supplements.today.skippedFor',
                { name: e.name },
              )}
              onClick={() => {
                press(e, which);
              }}
              className={cn(
                toggleClass,
                pressed
                  ? 'border-primary bg-primary text-on-primary'
                  : 'border-line bg-surface text-ink',
              )}
            >
              {pressed ? <Icon aria-hidden="true" className="size-4 shrink-0" /> : null}
              <span aria-hidden="true">{t(`screens.supplements.today.${which}`)}</span>
            </button>
          );
        })}
      </div>
    </li>
  );

  const by = (g: TodayEntry['group']) => view.entries.filter((e) => e.group === g);
  const due = by('due');
  const conditional = by('conditional');
  const asNeeded = by('asNeeded');

  return (
    <section aria-labelledby={titleId} className="mt-6 flex flex-col gap-3">
      <h2 id={titleId} className="text-xl">
        {t('screens.supplements.today.title')}
      </h2>
      {!online ? (
        <p className="text-sm text-ink-muted">{t('screens.supplements.today.offline')}</p>
      ) : null}
      <Notice tone="danger">{failed ? t('screens.supplements.today.failed') : null}</Notice>
      {due.length > 0 ? <ul className="flex flex-col gap-2">{due.map(row)}</ul> : null}
      {conditional.length > 0 ? (
        <>
          <h3 className="font-semibold">{t('screens.supplements.today.conditional')}</h3>
          <ul className="flex flex-col gap-2">{conditional.map(row)}</ul>
        </>
      ) : null}
      {asNeeded.length > 0 ? (
        <details className="flex flex-col gap-2">
          <summary className="min-h-11 cursor-pointer py-2 font-semibold">
            {t('screens.supplements.today.asNeeded')}
          </summary>
          <ul className="flex flex-col gap-2">{asNeeded.map(row)}</ul>
        </details>
      ) : null}
    </section>
  );
}
