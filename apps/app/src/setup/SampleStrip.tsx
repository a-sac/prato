/**
 * The live sample-week strip of the setup flow (spec 028g AC15). Reads `GET /api/weeks/sample`
 * (next week's shared cells as names; nothing is stored) and refetches `SAMPLE_REFRESH_MS` after
 * the last successful write anywhere on the screen, so it changes when answers change. No € until
 * 061 has prices (DR-58). A rate-limited read retries after `retry-after`; any other failed read
 * is a warning only: answers are saved on their own.
 */
import { weekdayOf } from '@prato/domain';
import { queryOptions, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { Circle, CircleCheck } from 'lucide-react';
import { useEffect, useId } from 'react';
import { Notice } from '@/components/notice';
import { WEEKDAY_LONG } from '@/context/weekdays';
import { t, type MessageKey } from '@/i18n';
import { WeekLoadError, type SampleWeek, type WeekApi } from '@/week/api';
import { weekKey } from '@/week/query';

export const SAMPLE_REFRESH_MS = 600;
export const sampleKey = [...weekKey, 'sample'] as const;
/** Wait before retrying a rate-limited read when the server sends no usable `retry-after`. */
export const SAMPLE_LIMITED_RETRY_MS = 3_000;
const MAX_LIMITED_RETRY_MS = 60_000;

const rateLimited = (error: unknown): error is WeekLoadError =>
  error instanceof WeekLoadError && error.status === 429;

export function sampleQuery(api: WeekApi) {
  return queryOptions({
    queryKey: sampleKey,
    queryFn: () => api.sample(),
    networkMode: 'always',
    staleTime: 30_000,
    // The route is rate limited (20 a minute): refetch only after writes and on mount (mounts are
    // rare). Writes made while the strip is not mounted (Eu → Preferências) are not observed, so
    // a fresh mount must never show the cached pre-answer week.
    refetchOnMount: 'always',
    // A 429 after a burst of answers must not leave the last answer unreflected: retry it once the
    // window allows (retry-after), so the strip catches up without another write. Other failures
    // stay a warning.
    retry: (failures, error) => rateLimited(error) && failures < 3,
    retryDelay: (_failures, error) =>
      rateLimited(error) && error.retryAfterS !== undefined
        ? Math.min(error.retryAfterS * 1000, MAX_LIMITED_RETRY_MS)
        : SAMPLE_LIMITED_RETRY_MS,
    refetchOnWindowFocus: false,
  });
}

const INITIAL: Record<number, MessageKey> = {
  0: 'screens.setup.sample.initials.mon',
  1: 'screens.setup.sample.initials.tue',
  2: 'screens.setup.sample.initials.wed',
  3: 'screens.setup.sample.initials.thu',
  4: 'screens.setup.sample.initials.fri',
  5: 'screens.setup.sample.initials.sat',
  6: 'screens.setup.sample.initials.sun',
};

const MEAL: Record<'lunch' | 'dinner', MessageKey> = {
  lunch: 'screens.routine.meal.lower.lunch',
  dinner: 'screens.routine.meal.lower.dinner',
};

const plural = (n: number, one: MessageKey, other: MessageKey) =>
  n === 1 ? t(one) : t(other, { n });

/** A write's outcome: the adapters resolve `{ ok: false }` on an HTTP failure. */
const succeeded = (data: unknown) =>
  !(typeof data === 'object' && data !== null && (data as { ok?: unknown }).ok === false);

/** Refetches the sample `SAMPLE_REFRESH_MS` after the last successful mutation. */
function useRefreshAfterWrites() {
  const queryClient = useQueryClient();
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = queryClient.getMutationCache().subscribe((event) => {
      if (event.type !== 'updated' || event.action.type !== 'success') return;
      if (!succeeded(event.action.data)) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        timer = undefined;
        void queryClient.invalidateQueries({ queryKey: sampleKey, exact: true });
      }, SAMPLE_REFRESH_MS);
    });
    return () => {
      unsubscribe();
      // A write just before unmounting (ticking an answer, then "Continuar") must not be dropped.
      if (timer !== undefined) {
        clearTimeout(timer);
        void queryClient.invalidateQueries({ queryKey: sampleKey, exact: true });
      }
    };
  }, [queryClient]);
}

function Week({ sample }: { sample: SampleWeek }) {
  const meals = sample.days.flatMap((d) => d.meals.map((m) => ({ ...m, date: d.date })));
  const filled = meals.filter((m) => m.name !== null).length;
  const listId = useId();
  return (
    <>
      <p className="font-medium">
        {plural(
          sample.people,
          'screens.setup.sample.title.one',
          'screens.setup.sample.title.other',
        )}
      </p>
      {/* Visual only: the summary and the list below say the same in words. */}
      <ol aria-hidden="true" className="grid grid-cols-7 gap-1">
        {sample.days.map((d) => {
          const on = d.meals.some((m) => m.name !== null);
          const Icon = on ? CircleCheck : Circle;
          return (
            <li
              key={d.date}
              data-day={d.date}
              data-filled={on}
              className="flex flex-col items-center gap-0.5 text-sm"
            >
              {t(INITIAL[weekdayOf(d.date)] ?? 'screens.setup.sample.initials.mon')}
              <Icon className={on ? 'size-5 text-primary' : 'size-5 text-ink-muted'} />
            </li>
          );
        })}
      </ol>
      <p>
        {t(
          // A one-person household sees its own cells: none is shared.
          sample.people === 1 ? 'screens.setup.sample.filledSolo' : 'screens.setup.sample.filled',
          { n: filled, t: meals.length },
        )}
      </p>
      <p>
        {t('screens.setup.sample.dishes', {
          casa: plural(
            sample.known,
            'screens.setup.sample.known.one',
            'screens.setup.sample.known.other',
          ),
          novos: plural(
            sample.new,
            'screens.setup.sample.new.one',
            'screens.setup.sample.new.other',
          ),
        })}
      </p>
      <details>
        <summary id={listId} className="flex min-h-11 cursor-pointer items-center font-medium">
          {t('screens.setup.sample.show')}
        </summary>
        <ul aria-labelledby={listId} className="space-y-1 pb-2">
          {meals.map((m) => {
            const vars = {
              dia: t(WEEKDAY_LONG[weekdayOf(m.date)]),
              refeicao: t(MEAL[m.meal]),
            };
            return (
              <li key={`${m.date}:${m.meal}`}>
                {m.name === null
                  ? t('screens.setup.sample.mealEmpty', vars)
                  : t('screens.setup.sample.meal', { ...vars, prato: m.name })}
              </li>
            );
          })}
        </ul>
      </details>
      <p className="text-sm text-ink-muted">{t('screens.setup.sample.note')}</p>
    </>
  );
}

export function SampleStrip() {
  const { week } = useRouter().options.context;
  const query = useQuery(sampleQuery(week));
  useRefreshAfterWrites();
  const headingId = useId();
  const data = query.data;
  return (
    <section
      aria-labelledby={headingId}
      className="space-y-2 rounded-card border border-line bg-surface p-3"
    >
      <h2 id={headingId} className="text-base font-semibold">
        {t('screens.setup.sample.label')}
      </h2>
      {data && 'empty' in data ? <p>{t('screens.setup.sample.empty')}</p> : null}
      {data && !('empty' in data) ? <Week sample={data} /> : null}
      <div role="status" className="text-sm text-ink-muted">
        {query.isFetching ? t('screens.setup.sample.loading') : null}
      </div>
      <Notice tone="warning">
        {query.isError && !query.isFetching ? t('screens.setup.sample.failed') : null}
      </Notice>
    </section>
  );
}
