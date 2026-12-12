import { addDays, localIsoDate, weekStart } from '@prato/domain';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useRouter } from '@tanstack/react-router';
import { Suspense, lazy, useCallback, useEffect, useState } from 'react';
import { meKey } from '@/auth/session';
import { nativeNeutralButtonClass } from '@/components/button-classes';
import { Button } from '@/components/form';
import { Notice } from '@/components/notice';
import { DelayedLoadingState, EmptyState, ErrorState } from '@/components/states';
import { t } from '@/i18n';
import type { MessageKey } from '@/i18n';
import { useNowMs } from '@/lib/use-now';
import { useOnline } from '@/lib/use-online';
import { cn } from '@/lib/utils';
import { recipeListQuery } from '@/recipes/query';
import { Screen } from '@/shell/Screen';
import { WeekLoadError } from '@/week/api';
import type { SwapOption, WeekError, WeekResult, WeekView } from '@/week/api';
import { DayCard } from '@/week/DayCard';
import type { SwapRequest } from '@/week/SwapSheet';
import { ProposalBanner } from '@/week/ProposalBanner';
import { weekKey, weekQuery } from '@/week/query';

// React Aria stays out of the entry chunk (ADR-063).
const AlertDialog = lazy(() =>
  import('@/components/alert-dialog').then((m) => ({ default: m.AlertDialog })),
);
const SwapSheet = lazy(() => import('@/week/SwapSheet').then((m) => ({ default: m.SwapSheet })));

const primaryLinkClass =
  'flex min-h-11 w-full items-center justify-center rounded-input bg-primary px-4 font-semibold text-on-primary';
const actionBar = 'sticky bottom-[calc(var(--prato-nav-offset)+0.5rem)] mt-2';
const rangeFormat = new Intl.DateTimeFormat('pt-PT', {
  timeZone: 'UTC',
  day: 'numeric',
  month: 'short',
});
const fmt = (date: string) => rangeFormat.format(Date.parse(`${date}T00:00:00Z`));

/** This and next Lisbon Monday. */
export function weekStarts(nowMs: number): { this: string; next: string } {
  const monday = weekStart(localIsoDate(nowMs, 'Europe/Lisbon'));
  return { this: monday, next: addDays(monday, 7) };
}

type Which = 'this' | 'next';
type Busy = 'generate' | 'approve' | 'undo' | 'swap';

const BUSY: Record<Busy, MessageKey> = {
  generate: 'screens.week.generating',
  approve: 'screens.week.approving',
  undo: 'screens.week.undoing',
  swap: 'screens.week.swap.swapping',
};

/** Refusals that are not failures: shown as a warning, and the week is read again. */
const WARNINGS: Partial<Record<string, MessageKey>> = {
  WEEK_STALE: 'screens.week.stale',
  NOT_AN_OPTION: 'screens.week.swap.notAnOption',
  OTHERS_CELL: 'screens.week.swap.othersCell',
};

/** The last swap, for "Desfazer" (DR-30): the meal and the recipe it had before, when restorable. */
interface LastSwap {
  key: string;
  previous: string | null;
}

const isCode = (error: WeekError, code: string) => typeof error === 'object' && error.code === code;

/**
 * Semana (spec 033c): this or next week as a stored proposal that both members review and approve.
 * The viewer's own meals come from the server already scoped to them. Built against `WeekApi`
 * (033b contract).
 */
export function Semana() {
  const { week: api, recipes } = useRouter().options.context;
  const queryClient = useQueryClient();
  const online = useOnline();
  const [which, setWhich] = useState<Which>('this');
  const [busy, setBusy] = useState<null | Busy>(null);
  const [message, setMessage] = useState<MessageKey | null>(null);
  const [swapping, setSwapping] = useState<SwapRequest | null>(null);
  const [lastSwap, setLastSwap] = useState<LastSwap | null>(null);
  const [noRecipes, setNoRecipes] = useState(false);
  const nowMs = useNowMs();
  const today = localIsoDate(nowMs, 'Europe/Lisbon');
  const start = weekStarts(nowMs)[which];
  const query = useQuery(weekQuery(api, start));
  const week: WeekView | null | undefined = query.data;
  const recipeList = useQuery({
    ...recipeListQuery(recipes),
    enabled: week === null,
    retry: false,
  });

  const status = query.error instanceof WeekLoadError ? query.error.status : 0;
  useEffect(() => {
    if (status === 401) void queryClient.invalidateQueries({ queryKey: meKey });
  }, [status, queryClient]);

  async function run(
    kind: Busy,
    action: () => Promise<WeekResult>,
    offline: MessageKey = 'screens.week.needsConnection',
  ): Promise<boolean> {
    if (!online) {
      setMessage(offline);
      return false;
    }
    setBusy(kind);
    setMessage(null);
    setLastSwap(null);
    const res = await action();
    setBusy(null);
    if (res.ok) {
      // A poll still in flight would land after this and overwrite it with an older revision.
      await queryClient.cancelQueries({ queryKey: [...weekKey, start] });
      if (res.week) queryClient.setQueryData([...weekKey, start], res.week);
      else await queryClient.invalidateQueries({ queryKey: [...weekKey, start] });
      return true;
    }
    if (isCode(res.error, 'NO_RECIPES')) {
      setNoRecipes(true);
      return false;
    }
    const code = typeof res.error === 'object' ? res.error.code : undefined;
    const warning = code ? WARNINGS[code] : undefined;
    setMessage(warning ?? 'screens.week.failed');
    if (warning || code === 'MEAL_NOT_FOUND')
      await queryClient.invalidateQueries({ queryKey: [...weekKey, start] });
    return false;
  }

  const loadOptions = useCallback((key: string) => api.options(start, key), [api, start]);

  function swapTo(key: string, recipeId: string, previous: string | null, undo = false) {
    const rev = queryClient.getQueryData<WeekView | null>([...weekKey, start])?.rev;
    if (rev === undefined) return;
    void run(
      'swap',
      () => api.swap(start, key, recipeId, rev),
      'screens.week.swap.needsConnection',
    ).then(async (ok) => {
      if (!ok || undo) return;
      setLastSwap({ key, previous: null });
      if (previous === null) return;
      // The server takes only a listed option (AC9): offer "Desfazer" only while the previous dish
      // still is one.
      const listed = await api.options(start, key);
      if (listed.ok && listed.options.some((o) => o.id === previous))
        setLastSwap((last) => (last?.key === key ? { key, previous } : last));
    });
  }

  const pick = (option: SwapOption) => {
    if (!swapping || !week) return;
    const key = swapping.key;
    // "Desfazer" only where re-picking the previous recipe restores the meal exactly: not a
    // leftover (it would come back as a fresh cook) and not a personal meal measured against the
    // viewer's plan (its equivalents and fit are not restored), ADR-067.
    const cell = week.meals.find((m) => m.key === key);
    const personal = week.mine.meals.find((m) => m.key === key);
    const previous = cell
      ? cell.leftoverOf === null
        ? cell.recipeId
        : null
      : personal && !(key in week.mine.fits)
        ? personal.recipeId
        : null;
    swapTo(key, option.id, previous);
  };

  const generate = () => {
    void run('generate', () => api.generate(start, week?.rev ?? null));
  };
  const approve = (approved: boolean) => {
    if (week) void run(approved ? 'approve' : 'undo', () => api.approve(start, week.rev, approved));
  };

  if (query.isError && week === undefined) {
    return (
      <ErrorState
        onRetry={() => {
          void query.refetch();
        }}
      />
    );
  }

  const noRecipesNow = noRecipes || (recipeList.data?.length === 0 && week === null);
  const self = week?.members.find((m) => m.isSelf);

  return (
    <Screen title={t('nav.week')}>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        <div role="group" aria-label={t('screens.week.pickWeek')} className="flex gap-2">
          {(['this', 'next'] as const).map((w) => (
            <button
              key={w}
              type="button"
              aria-pressed={which === w}
              onClick={() => {
                setWhich(w);
                setMessage(null);
                setNoRecipes(false);
                setLastSwap(null);
              }}
              className={cn(
                'min-h-11 min-w-11 rounded-input border px-3 font-semibold',
                which === w
                  ? 'border-primary bg-primary text-on-primary'
                  : 'border-line bg-surface text-ink',
              )}
            >
              {t(w === 'this' ? 'screens.week.thisWeek' : 'screens.week.nextWeek')}
            </button>
          ))}
        </div>
        <Link
          to="/receitas"
          className="inline-flex min-h-11 min-w-11 items-center px-2 font-semibold text-primary underline"
        >
          {t('screens.recipes.weekLink')}
        </Link>
      </div>
      <p className="mt-1 text-sm text-ink-muted">
        {t('screens.week.range', { from: fmt(start), to: fmt(addDays(start, 6)) })}
      </p>

      <div role="status" aria-live="polite" className="mt-2 flex flex-col gap-2">
        {busy ? <p>{t(BUSY[busy])}</p> : null}
        {lastSwap && !busy ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-input border border-line bg-surface-2 px-3 py-1">
            <p>{t('screens.week.swap.swapped')}</p>
            {lastSwap.previous !== null ? (
              <Button
                className={nativeNeutralButtonClass}
                onClick={() => {
                  if (lastSwap.previous !== null)
                    swapTo(lastSwap.key, lastSwap.previous, null, true);
                }}
              >
                {t('screens.week.swap.undo')}
              </Button>
            ) : null}
          </div>
        ) : null}
        {week ? <ProposalBanner week={week} /> : null}
      </div>
      <Notice tone="danger">
        {message && !Object.values(WARNINGS).includes(message) ? t(message) : null}
      </Notice>
      <Notice tone="warning">
        {message && Object.values(WARNINGS).includes(message) ? t(message) : null}
      </Notice>

      {week === undefined || (week === null && recipeList.isPending && !noRecipes) ? (
        <DelayedLoadingState />
      ) : week === null ? (
        noRecipesNow ? (
          <EmptyState
            title={t('screens.week.noRecipesTitle')}
            body={t('screens.week.noRecipesBody')}
            action={
              <Link to="/receitas/nova" className={primaryLinkClass}>
                {t('screens.week.addRecipe')}
              </Link>
            }
          />
        ) : (
          <>
            <EmptyState title={t('screens.week.emptyTitle')} body={t('screens.week.emptyBody')} />
            <div className={actionBar}>
              <Button
                aria-disabled={busy !== null}
                className="w-full"
                onClick={() => {
                  if (!busy) generate();
                }}
              >
                {t('screens.week.generate')}
              </Button>
            </div>
          </>
        )
      ) : (
        <div className="mt-3 flex flex-col gap-3">
          {week.drift ? <Notice tone="warning">{t('screens.week.drift')}</Notice> : null}
          {week.relaxed ? <Notice tone="info">{t('screens.week.relaxed')}</Notice> : null}
          <div
            role="group"
            aria-label={t('screens.week.daysLabel')}
            className="flex flex-col gap-3"
          >
            {Array.from({ length: 7 }, (_, i) => addDays(start, i))
              .filter(
                (d) =>
                  d >= today ||
                  week.meals.some((c) => c.date === d) ||
                  week.mine.meals.some((m) => m.date === d),
              )
              .map((d) => (
                <DayCard
                  key={d}
                  week={week}
                  date={d}
                  onSwap={(r) => {
                    if (!online) {
                      setMessage('screens.week.swap.needsConnection');
                      return;
                    }
                    setSwapping(r);
                  }}
                />
              ))}
          </div>
          <div className={cn(actionBar, 'flex flex-col gap-2')}>
            {self?.approved ? (
              <Button
                aria-disabled={busy !== null}
                className={nativeNeutralButtonClass}
                onClick={() => {
                  if (!busy) approve(false);
                }}
              >
                {t('screens.week.undoApprove')}
              </Button>
            ) : (
              <Button
                aria-disabled={busy !== null}
                onClick={() => {
                  if (!busy) approve(true);
                }}
              >
                {t('screens.week.approve')}
              </Button>
            )}
            {swapping ? (
              <Suspense fallback={null}>
                <SwapSheet
                  key={swapping.key}
                  request={swapping}
                  load={loadOptions}
                  onPick={pick}
                  onClose={() => {
                    setSwapping(null);
                  }}
                />
              </Suspense>
            ) : null}
            <Suspense fallback={null}>
              <AlertDialog
                triggerLabel={t('screens.week.regenerate')}
                title={t('screens.week.regenerateTitle')}
                description={t('screens.week.regenerateBody')}
                cancelLabel={t('screens.week.regenerateKeep')}
                actionLabel={t('screens.week.regenerate')}
                onAction={generate}
              />
            </Suspense>
          </div>
        </div>
      )}
    </Screen>
  );
}
