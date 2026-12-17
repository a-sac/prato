import { SLOT_ORDER, TIMING_ORDER, localIsoDate } from '@prato/domain';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { Plus } from 'lucide-react';
import { Suspense, lazy, useEffect, useRef, useState } from 'react';
import { nativeNeutralButtonClass } from '@/components/button-classes';
import { Button } from '@/components/form';
import { Notice } from '@/components/notice';
import { DelayedLoadingState, EmptyState, ErrorState } from '@/components/states';
import { t } from '@/i18n';
import { useNowMs } from '@/lib/use-now';
import { useOnline } from '@/lib/use-online';
import { BackToEu } from '@/shell/BackToEu';
import { Screen } from '@/shell/Screen';
import { supplementsKey, supplementsTodayKey } from '@/supplements/api';
import type { ApiIssue, SaveResult, SupplementItem } from '@/supplements/api';
import { doseLabel, frequencyLabel, timingLabel } from '@/supplements/labels';
import { hasReviewNote, ReviewNotes } from '@/supplements/ReviewNotes';
import { SourceBadge } from '@/supplements/SourceBadge';
import { SupplementForm } from '@/supplements/SupplementForm';
import type { FormValue } from '@/supplements/SupplementForm';

// React Aria stays out of the entry chunk (ADR-063); the PWA still precaches the chunk.
const AlertDialog = lazy(() =>
  import('@/components/alert-dialog').then((m) => ({ default: m.AlertDialog })),
);

const order = (i: SupplementItem): [number, number] => [
  TIMING_ORDER.indexOf(i.spec.timing.at),
  i.spec.timing.slot ? SLOT_ORDER.indexOf(i.spec.timing.slot) : -1,
];
/** `TIMING_ORDER`, then meal order; the server's order (by name) breaks ties (stable sort). */
function byTiming(items: readonly SupplementItem[]): SupplementItem[] {
  return [...items].sort((a, b) => {
    const [at1, s1] = order(a);
    const [at2, s2] = order(b);
    return at1 - at2 || s1 - s2;
  });
}

const dateFormat = new Intl.DateTimeFormat('pt-PT', {
  timeZone: 'Europe/Lisbon',
  dateStyle: 'long',
});
const longDate = (iso: string) => dateFormat.format(Date.parse(`${iso}T12:00:00Z`));

type Mode = { kind: 'new' } | { kind: 'edit'; id: string } | null;

/**
 * Eu → Suplementos (spec 025g): the caller's own list. Records only: no recommendation, dose
 * judgement or score. Items not from the dietitian sit in "Fora do plano da nutricionista" with a
 * neutral note; stopped ones are collapsed. Only `/api/me/supplements*` is read, so nothing about
 * another member can appear here.
 */
export function Suplementos() {
  const queryClient = useQueryClient();
  const { supplements: api } = useRouter().options.context;
  const online = useOnline();
  const nowMs = useNowMs();
  const query = useQuery({
    queryKey: supplementsKey,
    queryFn: () => api.list(),
    networkMode: 'always',
  });
  const [mode, setMode] = useState<Mode>(null);
  const [saving, setSaving] = useState(false);
  const [issues, setIssues] = useState<readonly ApiIssue[]>([]);
  const [notice, setNotice] = useState<'saved' | 'savedWithNote' | 'stopped' | 'resumed' | null>(
    null,
  );
  const [rowFailed, setRowFailed] = useState(false);
  const addRef = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const toggledId = useRef<string | null>(null);
  const stoppedSummary = useRef<HTMLElement>(null);

  // Closing the form unmounts the focused Save/Cancel button: put focus back on "Adicionar".
  useEffect(() => {
    if (mode === null && restoreFocus.current) {
      restoreFocus.current = false;
      addRef.current?.focus();
    }
  }, [mode]);

  // Stop/resume moves the row to another section and unmounts the focused button: focus its
  // counterpart (Retomar/Parar). Inside the collapsed "Parados" group that is not reachable, so
  // focus the group's summary instead.
  useEffect(() => {
    const id = toggledId.current;
    if (id === null || !query.data) return;
    toggledId.current = null;
    const counterpart = document.getElementById(`supl-toggle-${id}`);
    if (counterpart && !counterpart.closest('details:not([open])')) counterpart.focus();
    else stoppedSummary.current?.focus();
  });

  async function refresh() {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: supplementsKey }),
      queryClient.invalidateQueries({ queryKey: supplementsTodayKey }),
    ]);
  }

  function guard(): boolean {
    return online;
  }

  async function run(action: () => Promise<{ ok: boolean }>): Promise<boolean> {
    const ok = await action().then(
      (r) => r.ok,
      () => false,
    );
    await refresh();
    return ok;
  }

  async function submit(value: FormValue) {
    if (!guard() || saving) return;
    setSaving(true);
    setIssues([]);
    setNotice(null);
    let res: SaveResult;
    try {
      res =
        mode?.kind === 'edit'
          ? await api.update(
              mode.id,
              value.spec,
              value.source,
              query.data?.find((i) => i.id === mode.id)?.stoppedOn ?? null,
            )
          : await api.create(value.spec, value.source);
    } catch {
      res = { ok: false, error: 'network', issues: [] };
    }
    setSaving(false);
    if (res.ok) {
      restoreFocus.current = true;
      setMode(null);
      setNotice(res.item && hasReviewNote(res.item.review) ? 'savedWithNote' : 'saved');
      await refresh();
    } else if (res.issues.length > 0) {
      setIssues(res.issues);
    } else {
      setIssues([{ code: 'other', path: '' }]);
    }
  }

  async function changeStop(item: SupplementItem, stoppedOn: string | null) {
    if (!guard()) return;
    setNotice(null);
    setRowFailed(false);
    const ok = await run(() => api.update(item.id, item.spec, item.source, stoppedOn));
    if (!ok) setRowFailed(true);
    else {
      toggledId.current = item.id;
      setNotice(stoppedOn === null ? 'resumed' : 'stopped');
    }
  }

  async function remove(item: SupplementItem) {
    if (!guard()) return;
    setNotice(null);
    setRowFailed(false);
    const ok = await run(() => api.remove(item.id));
    if (!ok) setRowFailed(true);
    else addRef.current?.focus();
  }

  if (query.isError && !query.data) {
    return (
      <>
        <BackToEu />
        <Screen title={t('screens.supplements.title')}>
          <ErrorState
            onRetry={() => {
              void query.refetch();
            }}
          />
        </Screen>
      </>
    );
  }

  const items = query.data;
  const active = byTiming(items?.filter((i) => i.stoppedOn === null) ?? []);
  const inPlan = active.filter((i) => i.source === 'dietitian');
  const outside = active.filter((i) => i.source !== 'dietitian');
  const stopped = items?.filter((i) => i.stoppedOn !== null) ?? [];
  const today = localIsoDate(nowMs, 'Europe/Lisbon');

  const itemRow = (i: SupplementItem) => {
    const name = i.spec.name;
    const stoppedItem = i.stoppedOn !== null;
    return (
      <li
        key={i.id}
        className="flex flex-col gap-2 rounded-input border border-line bg-surface p-3"
      >
        <div className="min-w-0">
          <p className="font-semibold [overflow-wrap:anywhere]">{name}</p>
          <p className="text-sm text-ink-muted">
            {[
              i.spec.dose ? doseLabel(i.spec.dose) : null,
              timingLabel(i.spec.timing),
              frequencyLabel(i.spec.frequency),
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
          {i.spec.notes ? <p className="text-sm [overflow-wrap:anywhere]">{i.spec.notes}</p> : null}
          {stoppedItem && i.stoppedOn ? (
            <p className="text-sm text-ink-muted">
              {t('screens.supplements.stoppedOn', { date: longDate(i.stoppedOn) })}
            </p>
          ) : null}
          <SourceBadge source={i.source} />
        </div>
        {!stoppedItem ? <ReviewNotes review={i.review} /> : null}
        <div className="flex flex-wrap gap-2">
          <Button
            aria-label={t('screens.supplements.editNamed', { name })}
            className={nativeNeutralButtonClass}
            onClick={() => {
              setIssues([]);
              setNotice(null);
              setMode({ kind: 'edit', id: i.id });
            }}
          >
            {t('screens.supplements.edit')}
          </Button>
          <Button
            id={`supl-toggle-${i.id}`}
            aria-label={t(
              stoppedItem ? 'screens.supplements.resumeNamed' : 'screens.supplements.stopNamed',
              { name },
            )}
            className={nativeNeutralButtonClass}
            onClick={() => {
              void changeStop(i, stoppedItem ? null : today);
            }}
          >
            {t(stoppedItem ? 'screens.supplements.resume' : 'screens.supplements.stop')}
          </Button>
          <Suspense
            fallback={
              <Button aria-disabled="true" className={nativeNeutralButtonClass}>
                {t('screens.supplements.delete')}
              </Button>
            }
          >
            <AlertDialog
              triggerLabel={t('screens.supplements.delete')}
              triggerAriaLabel={t('screens.supplements.deleteNamed', { name })}
              triggerClassName="px-4"
              title={t('screens.supplements.deleteDialog.title')}
              description={`${t('screens.supplements.deleteDialog.named', { name })} ${t('screens.supplements.deleteDialog.body')}`}
              cancelLabel={t('screens.supplements.deleteDialog.keep')}
              actionLabel={t('screens.supplements.deleteDialog.confirm')}
              onAction={() => {
                void remove(i);
              }}
            />
          </Suspense>
        </div>
      </li>
    );
  };

  const editing = mode?.kind === 'edit' ? items?.find((i) => i.id === mode.id) : undefined;

  return (
    <>
      <BackToEu />
      <Screen title={t('screens.supplements.title')}>
        <p className="mt-3">{t('screens.supplements.intro')}</p>
        <div role="status">
          {notice === 'saved'
            ? t('screens.supplements.form.saved')
            : notice === 'savedWithNote'
              ? t('screens.supplements.review.savedWithNote')
              : notice === 'stopped'
                ? t('screens.supplements.stoppedStatus')
                : notice === 'resumed'
                  ? t('screens.supplements.resumedStatus')
                  : null}
        </div>
        <Notice tone="warning">{!online ? t('screens.supplements.errors.offline') : null}</Notice>
        <Notice tone="danger">{rowFailed ? t('screens.supplements.errors.failed') : null}</Notice>
        {!items ? (
          <DelayedLoadingState />
        ) : (
          <div className="mt-4 flex flex-col gap-6">
            {mode ? (
              <SupplementForm
                key={mode.kind === 'edit' ? mode.id : 'new'}
                item={editing ?? null}
                saving={saving}
                serverIssues={issues}
                onSubmit={(v) => {
                  void submit(v);
                }}
                onCancel={() => {
                  restoreFocus.current = true;
                  setMode(null);
                  setIssues([]);
                }}
              />
            ) : (
              <Button
                ref={addRef}
                onClick={() => {
                  setIssues([]);
                  setNotice(null);
                  setMode({ kind: 'new' });
                }}
                className="self-start gap-2"
              >
                <Plus aria-hidden="true" className="size-5" />
                {t('screens.supplements.add')}
              </Button>
            )}
            {items.length === 0 ? (
              <EmptyState
                title={t('screens.supplements.emptyTitle')}
                body={t('screens.supplements.emptyBody')}
              />
            ) : null}
            {inPlan.length > 0 ? (
              <section aria-labelledby="supl-plano" className="flex flex-col gap-3">
                <h2 id="supl-plano" className="text-xl">
                  {t('screens.supplements.sections.plan')}
                </h2>
                <ul className="flex flex-col gap-2">{inPlan.map(itemRow)}</ul>
              </section>
            ) : null}
            {outside.length > 0 ? (
              <section aria-labelledby="supl-fora" className="flex flex-col gap-3">
                <h2 id="supl-fora" className="text-xl">
                  {t('screens.supplements.sections.outside')}
                </h2>
                <p>{t('screens.supplements.outsideNote')}</p>
                <p className="text-sm text-ink-muted">{t('screens.supplements.notInPlan')}</p>
                <ul className="flex flex-col gap-2">{outside.map(itemRow)}</ul>
              </section>
            ) : null}
            {stopped.length > 0 ? (
              <details className="flex flex-col gap-3">
                <summary
                  ref={stoppedSummary}
                  className="min-h-11 cursor-pointer py-2 text-xl font-semibold"
                >
                  {t('screens.supplements.sections.stopped')}
                </summary>
                <ul className="mt-2 flex flex-col gap-2">{stopped.map(itemRow)}</ul>
              </details>
            ) : null}
          </div>
        )}
      </Screen>
    </>
  );
}
