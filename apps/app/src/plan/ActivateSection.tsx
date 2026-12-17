/**
 * Activate and discard the open draft (spec 023d). There is no confirmation dialog for activating:
 * the tap after reviewing is the explicit act (safety 2) and the superseded version is kept
 * (DR-31). Discarding goes through an `AlertDialog` with the safe choice focused. Outcomes are
 * classified by `PlanApi`; server text is never rendered, only the catalog's.
 */
import { useQueryClient } from '@tanstack/react-query';
import { lazy, Suspense, useEffect, useId, useRef, useState } from 'react';
import { meKey } from '@/auth/session';
import { nativeNeutralButtonClass } from '@/components/button-classes';
import { Button, TextField } from '@/components/form';
import { NoticeBox } from '@/components/notice';
import { t } from '@/i18n';
import { useOnline } from '@/lib/use-online';
import { formatDay } from './format';
import type { PlanApi, PlanActionFailure, PlanVersionView } from './api';

// React Aria stays out of the entry chunk (ADR-063).
const AlertDialog = lazy(() =>
  import('@/components/alert-dialog').then((m) => ({ default: m.AlertDialog })),
);

/** A message that outlives the draft view; the screen shows it in its live region. */
export interface PlanNotice {
  tone: 'success' | 'warning';
  text: string;
}

export interface SectionProps {
  plan: PlanApi;
  draft: PlanVersionView;
  active: PlanVersionView | null;
  today: string;
  /** Refetches the plan; resolves true only when the refetch succeeded. */
  reload: () => Promise<boolean>;
  announce: (notice: PlanNotice) => void;
}

/** Outcomes shared by activate and discard that end with a refetch and a notice. */
function staleNotice(f: PlanActionFailure, scope: 'activate' | 'discard'): PlanNotice | null {
  if (f.kind === 'changed') return { tone: 'warning', text: t(`screens.plan.${scope}.changed`) };
  if (f.kind === 'notFound') return { tone: 'warning', text: t(`screens.plan.${scope}.notFound`) };
  return null;
}

/**
 * Refetch, then announce: the notice is only true once the screen shows the new state. When the
 * refetch fails the notice is held back and a retry is offered (`retryAlert` is the markup).
 */
function useSettle({ reload, announce }: Pick<SectionProps, 'reload' | 'announce'>) {
  const [held, setHeld] = useState<PlanNotice | null>(null);
  async function settle(notice: PlanNotice) {
    if (await reload()) {
      setHeld(null);
      announce(notice);
    } else setHeld(notice);
  }
  const retryAlert = held ? (
    <div role="alert" className="flex flex-col gap-3">
      <NoticeBox tone="danger">{t('screens.plan.loadFailed')}</NoticeBox>
      <Button
        onClick={() => {
          void settle(held);
        }}
        className={`self-start ${nativeNeutralButtonClass}`}
      >
        {t('screens.plan.retry')}
      </Button>
    </div>
  ) : null;
  return { settle, retryAlert };
}

export function ActivateSection({
  plan,
  draft,
  active,
  today,
  problems,
  reload,
  announce,
}: SectionProps & { problems: number }) {
  const queryClient = useQueryClient();
  const online = useOnline();
  const id = useId();
  const [date, setDate] = useState(today);
  const [dateError, setDateError] = useState<string | undefined>();
  const [failed, setFailed] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const [pending, setPending] = useState(false);
  const { settle, retryAlert } = useSettle({ reload, announce });
  const dateRef = useRef<HTMLInputElement>(null);
  const [focusTick, setFocusTick] = useState(0);
  useEffect(() => {
    // The button keeps focus otherwise; the field's error is read as its description.
    if (focusTick > 0) dateRef.current?.focus();
  }, [focusTick]);

  function fieldError(text: string) {
    setDateError(text);
    setFocusTick((n) => n + 1);
  }

  const minDay = active?.effectiveFrom ?? undefined;
  const blocked = problems > 0 ? 'blockedProblems' : !online ? 'offline' : null;
  const disabled = blocked !== null || pending;
  const reasonId = `${id}-motivo`;

  async function activate() {
    if (disabled) return;
    setFailed(false);
    setInvalid(false);
    if (date === '') {
      fieldError(t('screens.plan.activate.dateInvalid'));
      return;
    }
    setDateError(undefined);
    setPending(true);
    try {
      await submit();
    } finally {
      // Only now: the draft view stays mounted until the refetch ends, so a tap earlier would
      // send a second activation for a draft that is already active.
      setPending(false);
    }
  }

  async function submit() {
    const r = await plan.activate({ version: draft.version, rev: draft.rev, effectiveFrom: date });
    if (r.ok) {
      await settle({
        tone: 'success',
        text: t('screens.plan.activate.done', { date: formatDay(date) }),
      });
      return;
    }
    const f = r.failure;
    const stale = staleNotice(f, 'activate');
    if (stale) {
      await settle(stale);
    } else if (f.kind === 'dateInvalid') {
      fieldError(t('screens.plan.activate.dateInvalid'));
    } else if (f.kind === 'beforeActive') {
      const from = f.activeFrom ? formatDay(f.activeFrom) : '';
      fieldError(
        from
          ? t('screens.plan.activate.beforeActive', { date: from })
          : t('screens.plan.activate.beforeActiveUnknown'),
      );
    } else if (f.kind === 'invalid') {
      setInvalid(true);
      void reload();
    } else if (f.kind === 'unauthorized') {
      void queryClient.invalidateQueries({ queryKey: meKey });
    } else {
      setFailed(true);
    }
  }

  return (
    <section aria-label={t('screens.plan.activate.action')} className="flex flex-col gap-3">
      <TextField
        type="date"
        label={t('screens.plan.activate.since')}
        hint={t('screens.plan.activate.hint')}
        ref={dateRef}
        error={dateError}
        value={date}
        max={today}
        {...(minDay ? { min: minDay } : {})}
        onChange={(e) => {
          setDate(e.target.value);
          setDateError(undefined);
        }}
      />
      {retryAlert}
      {invalid && problems === 0 ? (
        <div role="alert">
          <NoticeBox tone="danger">{t('screens.plan.draft.problemsUnknown')}</NoticeBox>
        </div>
      ) : null}
      {failed ? (
        <div role="alert">
          <NoticeBox tone="danger">{t('screens.plan.activate.failed')}</NoticeBox>
        </div>
      ) : null}
      <Button
        aria-disabled={disabled ? true : undefined}
        aria-describedby={blocked ? reasonId : undefined}
        onClick={() => {
          void activate();
        }}
      >
        {pending ? t('screens.plan.activate.pending') : t('screens.plan.activate.action')}
      </Button>
      {blocked ? (
        <p id={reasonId} className="text-sm text-ink-muted">
          {t(`screens.plan.activate.${blocked}`)}
        </p>
      ) : null}
    </section>
  );
}

export function DiscardSection({ plan, draft, reload, announce }: SectionProps) {
  const queryClient = useQueryClient();
  const [failed, setFailed] = useState(false);
  const { settle, retryAlert } = useSettle({ reload, announce });

  async function discard() {
    setFailed(false);
    const r = await plan.discard({ version: draft.version, rev: draft.rev });
    if (r.ok) {
      await settle({ tone: 'success', text: t('screens.plan.discard.done') });
      return;
    }
    const stale = staleNotice(r.failure, 'discard');
    if (stale) {
      await settle(stale);
    } else if (r.failure.kind === 'unauthorized') {
      void queryClient.invalidateQueries({ queryKey: meKey });
    } else {
      setFailed(true);
    }
  }

  return (
    <div className="flex flex-col gap-3">
      {retryAlert}
      {failed ? (
        <div role="alert">
          <NoticeBox tone="danger">{t('screens.plan.discard.failed')}</NoticeBox>
        </div>
      ) : null}
      <Suspense fallback={null}>
        <AlertDialog
          triggerLabel={t('screens.plan.discard.trigger')}
          triggerClassName="w-full"
          title={t('screens.plan.discard.title')}
          description={t('screens.plan.discard.body')}
          cancelLabel={t('screens.plan.discard.cancel')}
          actionLabel={t('screens.plan.discard.confirm')}
          onAction={() => {
            void discard();
          }}
        />
      </Suspense>
    </div>
  );
}
