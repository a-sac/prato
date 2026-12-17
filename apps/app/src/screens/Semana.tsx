import { addDays, localIsoDate, weekStart } from '@prato/domain';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useRouter } from '@tanstack/react-router';
import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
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
import type { SwapOption, WeekError, WeekGuests, WeekResult, WeekView } from '@/week/api';
import { DayCard } from '@/week/DayCard';
import type { Feedback } from '@/week/DayCard';
import type { GuestInput, GuestOutcome, GuestRequest } from '@/week/GuestSheet';
import type { PickOutcome, SwapRequest } from '@/week/SwapSheet';
import { ProposalBanner } from '@/week/ProposalBanner';
import { weekKey, weekQuery } from '@/week/query';

// React Aria stays out of the entry chunk (ADR-063).
const AlertDialog = lazy(() =>
  import('@/components/alert-dialog').then((m) => ({ default: m.AlertDialog })),
);
const GuestSheet = lazy(() => import('@/week/GuestSheet').then((m) => ({ default: m.GuestSheet })));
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
type Busy = 'generate' | 'approve' | 'undo';

const BUSY: Record<Busy, MessageKey> = {
  generate: 'screens.week.generating',
  approve: 'screens.week.approving',
  undo: 'screens.week.undoing',
};

/** Refusals that are not failures: shown as a warning, and the week is read again. */
const WARNINGS: Partial<Record<string, MessageKey>> = {
  WEEK_STALE: 'screens.week.stale',
  NOT_AN_OPTION: 'screens.week.swap.notAnOption',
  OTHERS_CELL: 'screens.week.swap.othersCell',
};

/**
 * Swap feedback, shown under the meal it is about (DR-30): in progress, swapped (with the recipe
 * to restore when the server says "Desfazer" will be accepted) or an error.
 */
type SwapNote =
  | { key: string; kind: 'busy' }
  | { key: string; kind: 'swapped'; previous: string | null }
  | { key: string; kind: 'guests'; removed: boolean; previous: GuestInput | null }
  | { key: string; kind: 'error'; message: MessageKey; tone: 'warning' | 'danger' };

/** How long "Desfazer" stays for a guests change (DR-30: at least 5 s; never while it has focus). */
const GUESTS_UNDO_MS = 6000;

/** After "Desfazer" goes away, focus returns to the meal's own "Trocar" button. */
function focusSwapButton(key: string) {
  for (const el of document.querySelectorAll<HTMLElement>('[data-swap-key]'))
    if (el.dataset.swapKey === key) {
      el.focus();
      return;
    }
}

/** After the sheet closes or "Desfazer" goes away, focus returns to the meal's "Convidados" button. */
function focusGuestsButton(key: string) {
  for (const el of document.querySelectorAll<HTMLElement>('[data-guests-key]'))
    if (el.dataset.guestsKey === key) {
      el.focus();
      return;
    }
}

const toInput = (g: WeekGuests | undefined): GuestInput | null =>
  g ? { adults: g.adults, children: g.children, scale: g.scale, label: g.label } : null;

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
  const [note, setNote] = useState<SwapNote | null>(null);
  const [guesting, setGuesting] = useState<GuestRequest | null>(null);
  const [noRecipes, setNoRecipes] = useState(false);
  const [adoptedFor, setAdopted] = useState<{ start: string; n: number } | null>(null);
  const nowMs = useNowMs();
  const today = localIsoDate(nowMs, 'Europe/Lisbon');
  const start = weekStarts(nowMs)[which];
  const adopted = adoptedFor?.start === start ? adoptedFor.n : 0;
  const query = useQuery(weekQuery(api, start));
  const loadOptions = useCallback((key: string) => api.options(start, key), [api, start]);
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

  async function store(res: Extract<WeekResult, { ok: true }>) {
    // A poll still in flight would land after this and overwrite it with an older revision.
    await queryClient.cancelQueries({ queryKey: [...weekKey, start] });
    if (res.week) queryClient.setQueryData([...weekKey, start], res.week);
    else await queryClient.invalidateQueries({ queryKey: [...weekKey, start] });
  }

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
    setNote(null);
    setAdopted(null);
    const res = await action();
    setBusy(null);
    if (res.ok) {
      await store(res);
      if (kind === 'approve') setAdopted({ start, n: res.adopted ?? 0 });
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

  /**
   * One swap write. The server's answer says whether "Desfazer" will be accepted (`undo`), so no
   * second options read is needed. Refusals read the week again.
   */
  async function swapTo(key: string, recipeId: string): Promise<PickOutcome & { undo?: boolean }> {
    const rev = queryClient.getQueryData<WeekView | null>([...weekKey, start])?.rev;
    if (!online || rev === undefined)
      return { ok: false, message: 'screens.week.swap.needsConnection', tone: 'danger' };
    setMessage(null);
    setAdopted(null);
    const res = await api.swap(start, key, recipeId, rev);
    if (res.ok) {
      await store(res);
      return { ok: true, undo: res.undo === true };
    }
    const code = typeof res.error === 'object' ? res.error.code : undefined;
    const warning = code ? WARNINGS[code] : undefined;
    if (warning || code === 'MEAL_NOT_FOUND')
      await queryClient.invalidateQueries({ queryKey: [...weekKey, start] });
    return warning
      ? { ok: false, message: warning, tone: 'warning' }
      : { ok: false, message: 'screens.week.failed', tone: 'danger' };
  }

  /** A pick in the sheet: the sheet stays open on a refusal and shows it there. */
  const pick = async (option: SwapOption): Promise<PickOutcome> => {
    if (!swapping || !week) return { ok: false, message: 'screens.week.failed', tone: 'danger' };
    const key = swapping.key;
    const previous =
      week.meals.find((m) => m.key === key)?.recipeId ??
      week.mine.meals.find((m) => m.key === key)?.recipeId ??
      null;
    setNote({ key, kind: 'busy' });
    const outcome = await swapTo(key, option.id);
    setNote(
      outcome.ok
        ? { key, kind: 'swapped', previous: outcome.undo ? previous : null }
        : (last) => (last?.key === key && last.kind === 'busy' ? null : last),
    );
    return outcome;
  };

  /** One guests write against the cached `rev`; refusals read the week again. */
  async function putGuests(key: string, input: GuestInput | null): Promise<GuestOutcome> {
    const rev = queryClient.getQueryData<WeekView | null>([...weekKey, start])?.rev;
    if (!online || rev === undefined)
      return { ok: false, message: 'screens.week.guests.needsConnection', tone: 'warning' };
    setMessage(null);
    setAdopted(null);
    const res = await api.setGuests(start, key, input, rev);
    if (res.ok) {
      await store(res);
      return { ok: true };
    }
    const code = typeof res.error === 'object' ? res.error.code : undefined;
    const warning = code ? WARNINGS[code] : undefined;
    if (warning || code === 'MEAL_NOT_FOUND')
      await queryClient.invalidateQueries({ queryKey: [...weekKey, start] });
    return warning
      ? { ok: false, message: warning, tone: 'warning' }
      : { ok: false, message: 'screens.week.failed', tone: 'danger' };
  }

  const saveGuests = async (input: GuestInput | null): Promise<GuestOutcome> => {
    if (!guesting) return { ok: false, message: 'screens.week.failed', tone: 'danger' };
    const { key, date, meal } = guesting;
    const previous = toInput(week?.guests.find((g) => g.date === date && g.meal === meal));
    const outcome = await putGuests(key, input);
    if (outcome.ok) setNote({ key, kind: 'guests', removed: input === null, previous });
    return outcome;
  };

  // DR-30: the guests "Desfazer" goes away after a while, but not while it has keyboard focus.
  const guestsNote = note?.kind === 'guests' ? note : null;
  const undoExpired = useRef(false);
  useEffect(() => {
    if (!guestsNote) return;
    undoExpired.current = false;
    const id = setTimeout(() => {
      if (document.activeElement?.hasAttribute('data-guests-undo')) undoExpired.current = true;
      else setNote((last) => (last === guestsNote ? null : last));
    }, GUESTS_UNDO_MS);
    return () => {
      clearTimeout(id);
    };
  }, [guestsNote]);

  const undoGuests = async (key: string, previous: GuestInput | null) => {
    setNote({ key, kind: 'busy' });
    const outcome = await putGuests(key, previous);
    setNote(
      outcome.ok ? null : { key, kind: 'error', message: outcome.message, tone: outcome.tone },
    );
    focusGuestsButton(key);
  };

  const undo = async (key: string, previous: string) => {
    setNote({ key, kind: 'busy' });
    const outcome = await swapTo(key, previous);
    // Restored: the meal shows its previous dish again and the note goes away (as before the swap).
    setNote(
      outcome.ok ? null : { key, kind: 'error', message: outcome.message, tone: outcome.tone },
    );
    // "Desfazer" is gone: keep focus on this meal.
    focusSwapButton(key);
  };

  function noteFor(n: SwapNote): Feedback {
    return {
      status: (
        <>
          {n.kind === 'busy' ? (
            <p className="text-sm">{t('screens.week.swap.swapping')}</p>
          ) : n.kind === 'guests' ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-input border border-line bg-surface-2 px-3 py-1">
              <p>{t(n.removed ? 'screens.week.guests.removed' : 'screens.week.guests.saved')}</p>
              <Button
                className={nativeNeutralButtonClass}
                data-guests-undo=""
                onBlur={() => {
                  if (undoExpired.current) {
                    undoExpired.current = false;
                    setNote((last) => (last === n ? null : last));
                  }
                }}
                onClick={() => {
                  void undoGuests(n.key, n.previous);
                }}
              >
                {t('screens.week.guests.undo')}
              </Button>
            </div>
          ) : n.kind === 'swapped' ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-input border border-line bg-surface-2 px-3 py-1">
              <p>{t('screens.week.swap.swapped')}</p>
              {n.previous !== null ? (
                <Button
                  className={nativeNeutralButtonClass}
                  onClick={() => {
                    if (n.previous !== null) void undo(n.key, n.previous);
                  }}
                >
                  {t('screens.week.swap.undo')}
                </Button>
              ) : null}
            </div>
          ) : null}
        </>
      ),
      error: (
        <Notice tone={n.kind === 'error' ? n.tone : 'danger'}>
          {n.kind === 'error' ? t(n.message) : null}
        </Notice>
      ),
    };
  }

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
        <div role="group" aria-label={t('screens.week.pickWeek')} className="flex flex-wrap gap-2">
          {(['this', 'next'] as const).map((w) => (
            <button
              key={w}
              type="button"
              aria-pressed={which === w}
              onClick={() => {
                setWhich(w);
                setMessage(null);
                setNoRecipes(false);
                setNote(null);
                setAdopted(null);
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
        {week ? <ProposalBanner week={week} /> : null}
        {adopted > 0 ? (
          <p>
            {t(
              adopted === 1 ? 'screens.week.ideas.adopted.one' : 'screens.week.ideas.adopted.other',
              {
                n: adopted,
              },
            )}
          </p>
        ) : null}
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
          {week.carryDrift ? <Notice tone="warning">{t('screens.week.carryDrift')}</Notice> : null}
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
                  feedback={note ? { key: note.key, node: noteFor(note) } : null}
                  onGuests={(r) => {
                    setNote(null);
                    setGuesting(r);
                  }}
                  onSwap={(r) => {
                    if (!online) {
                      setNote({
                        key: r.key,
                        kind: 'error',
                        message: 'screens.week.swap.needsConnection',
                        tone: 'danger',
                      });
                      return;
                    }
                    setNote(null);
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
            {guesting ? (
              <Suspense fallback={null}>
                <GuestSheet
                  key={guesting.key}
                  request={guesting}
                  existing={toInput(
                    week.guests.find((g) => g.date === guesting.date && g.meal === guesting.meal),
                  )}
                  online={online}
                  onSave={saveGuests}
                  onClose={() => {
                    const key = guesting.key;
                    setGuesting(null);
                    requestAnimationFrame(() => {
                      focusGuestsButton(key);
                    });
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
