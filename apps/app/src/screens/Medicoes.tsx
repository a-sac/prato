import { localIsoDate } from '@prato/domain';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useRouter } from '@tanstack/react-router';
import { ChevronRight, Plus } from 'lucide-react';
import { Suspense, lazy, useEffect, useRef, useState } from 'react';
import { MEASUREMENTS_PAGE, measurementsKey, estimateKey } from '@/body/api';
import type { ApiIssue, BodyEntry, MeasurementInput } from '@/body/api';
import { decimal } from '@/body/issues';
import { MeasurementForm } from '@/body/MeasurementForm';
import type { MeasurementValue } from '@/body/MeasurementForm';
import { shortDate, Trend } from '@/body/Trend';
import { nativeNeutralButtonClass } from '@/components/button-classes';
import { Button } from '@/components/form';
import { Notice } from '@/components/notice';
import { DelayedLoadingState, EmptyState, ErrorState } from '@/components/states';
import { t } from '@/i18n';
import { useNowMs } from '@/lib/use-now';
import { useOnline } from '@/lib/use-online';
import { BackToEu } from '@/shell/BackToEu';
import { Screen } from '@/shell/Screen';

// React Aria stays out of the entry chunk (ADR-063).
const AlertDialog = lazy(() =>
  import('@/components/alert-dialog').then((m) => ({ default: m.AlertDialog })),
);

type Mode = { kind: 'new' } | { kind: 'edit'; entry: BodyEntry } | null;

function summary(e: BodyEntry): string {
  return [
    e.weightKg !== null
      ? t('screens.body.measurements.weightValue', { value: decimal(e.weightKg) })
      : null,
    e.bodyFatPct !== null
      ? t('screens.body.measurements.bodyFatValue', { value: decimal(e.bodyFatPct) })
      : null,
    e.waistCm !== null
      ? t('screens.body.measurements.waistValue', { value: decimal(e.waistCm) })
      : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

/**
 * Eu → Medições (spec 025b2): the caller's own dated entries and a plain weight line. No goal
 * weight, no up/down colours, no streaks. Only `/api/me/measurements*` is read, so nothing about
 * another member can appear here. The list is paged (newest first); same-day values come from the
 * server for that date, never from the loaded pages, so an older entry is never lost.
 */
export function Medicoes() {
  const queryClient = useQueryClient();
  const { body: api } = useRouter().options.context;
  const online = useOnline();
  const nowMs = useNowMs();
  const query = useInfiniteQuery({
    queryKey: measurementsKey,
    queryFn: ({ pageParam }) => api.list(pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) =>
      last.length < MEASUREMENTS_PAGE ? undefined : last[last.length - 1]?.date,
    networkMode: 'always',
  });
  const [mode, setMode] = useState<Mode>(null);
  const [saving, setSaving] = useState(false);
  const [issues, setIssues] = useState<readonly ApiIssue[]>([]);
  const [notice, setNotice] = useState<'saved' | 'deleted' | null>(null);
  const [failed, setFailed] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const addRef = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const today = localIsoDate(nowMs, 'Europe/Lisbon');

  useEffect(() => {
    if (mode === null && restoreFocus.current) {
      restoreFocus.current = false;
      addRef.current?.focus();
    }
  }, [mode]);

  async function refresh() {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: measurementsKey }),
      queryClient.invalidateQueries({ queryKey: estimateKey }),
    ]);
  }

  async function submit(v: MeasurementValue) {
    if (!online || saving) return;
    setSaving(true);
    setIssues([]);
    setNotice(null);
    setSaveFailed(false);
    // The API replaces the whole day, so a new entry on a day that already has values keeps them.
    // The day is read from the server: it may be older than any loaded page.
    let ex: BodyEntry | null = null;
    if (mode?.kind === 'new') {
      try {
        ex = await api.get(v.date);
      } catch {
        setSaving(false);
        setSaveFailed(true);
        return;
      }
    }
    const input: MeasurementInput = ex
      ? {
          ...(ex.weightKg !== null ? { weightKg: ex.weightKg } : {}),
          ...(ex.bodyFatPct !== null ? { bodyFatPct: ex.bodyFatPct } : {}),
          ...(ex.waistCm !== null ? { waistCm: ex.waistCm } : {}),
          ...v.input,
        }
      : v.input;
    const res = await api.save(v.date, input).catch(() => null);
    setSaving(false);
    if (res?.ok) {
      restoreFocus.current = true;
      setMode(null);
      setNotice('saved');
      await refresh();
    } else if (res && res.issues.length > 0) {
      setIssues(res.issues);
    } else {
      setSaveFailed(true);
    }
  }

  async function remove(date: string) {
    if (!online) return;
    setNotice(null);
    setFailed(false);
    const res = await api.remove(date).catch(() => null);
    if (res?.ok) {
      setNotice('deleted');
      addRef.current?.focus();
    } else setFailed(true);
    await refresh();
  }

  if (query.isError && !query.data) {
    return (
      <>
        <BackToEu />
        <Screen title={t('screens.body.measurements.title')}>
          <ErrorState
            onRetry={() => {
              void query.refetch();
            }}
          />
        </Screen>
      </>
    );
  }

  const entries = query.data?.pages.flat();

  return (
    <>
      <BackToEu />
      <Screen title={t('screens.body.measurements.title')}>
        <p className="mt-3">{t('screens.body.measurements.intro')}</p>
        <div role="status">
          {notice === 'saved'
            ? t('screens.body.measurements.saved')
            : notice === 'deleted'
              ? t('screens.body.measurements.deleted')
              : null}
        </div>
        <Notice tone="warning">{!online ? t('screens.body.errors.offline') : null}</Notice>
        <Notice tone="danger">
          {saveFailed || query.isFetchNextPageError ? t('screens.body.errors.failed') : null}
        </Notice>
        <Notice tone="danger">{failed ? t('screens.body.errors.rowFailed') : null}</Notice>
        {!entries ? (
          <DelayedLoadingState />
        ) : (
          <div className="mt-4 flex flex-col gap-6">
            {mode ? (
              <MeasurementForm
                key={mode.kind === 'edit' ? mode.entry.date : 'new'}
                entry={mode.kind === 'edit' ? mode.entry : null}
                today={today}
                saving={saving}
                serverIssues={issues}
                onSubmit={(v) => {
                  void submit(v);
                }}
                onCancel={() => {
                  restoreFocus.current = true;
                  setMode(null);
                  setIssues([]);
                  setSaveFailed(false);
                }}
              />
            ) : (
              <Button
                ref={addRef}
                onClick={() => {
                  setIssues([]);
                  setSaveFailed(false);
                  setNotice(null);
                  setMode({ kind: 'new' });
                }}
                className="gap-2 self-start"
              >
                <Plus aria-hidden="true" className="size-5" />
                {t('screens.body.measurements.add')}
              </Button>
            )}
            <Link
              to="/eu/estimativas"
              className="flex min-h-11 items-center gap-3 rounded-input border border-line bg-surface px-3 py-2 font-semibold"
            >
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                {t('screens.body.measurements.profileLink')}
              </span>
              <ChevronRight aria-hidden="true" className="size-5 shrink-0 text-ink-muted" />
            </Link>
            {entries.length === 0 ? (
              <EmptyState
                title={t('screens.body.measurements.emptyTitle')}
                body={t('screens.body.measurements.emptyBody')}
              />
            ) : (
              <>
                <Trend entries={entries} />
                <section aria-labelledby="medicoes-lista" className="flex flex-col gap-3">
                  <h2 id="medicoes-lista" className="text-xl">
                    {t('screens.body.measurements.listTitle')}
                  </h2>
                  <ul className="flex flex-col gap-2">
                    {entries.map((e) => {
                      const date = shortDate(e.date);
                      return (
                        <li
                          key={e.date}
                          className="flex flex-col gap-2 rounded-input border border-line bg-surface p-3"
                        >
                          <div className="min-w-0">
                            <p className="font-semibold">{date}</p>
                            <p className="text-sm text-ink-muted">{summary(e)}</p>
                          </div>
                          <div className="flex flex-wrap gap-2">
                            <Button
                              aria-label={t('screens.body.measurements.editDated', { date })}
                              className={nativeNeutralButtonClass}
                              onClick={() => {
                                setIssues([]);
                                setSaveFailed(false);
                                setNotice(null);
                                setMode({ kind: 'edit', entry: e });
                              }}
                            >
                              {t('screens.body.measurements.edit')}
                            </Button>
                            <Suspense
                              fallback={
                                <Button aria-disabled="true" className={nativeNeutralButtonClass}>
                                  {t('screens.body.measurements.delete')}
                                </Button>
                              }
                            >
                              <AlertDialog
                                triggerLabel={t('screens.body.measurements.delete')}
                                triggerAriaLabel={t('screens.body.measurements.deleteDated', {
                                  date,
                                })}
                                triggerClassName="px-4"
                                title={t('screens.body.measurements.deleteDialog.title')}
                                description={`${date}. ${t('screens.body.measurements.deleteDialog.body')}`}
                                cancelLabel={t('screens.body.measurements.deleteDialog.keep')}
                                actionLabel={t('screens.body.measurements.deleteDialog.confirm')}
                                onAction={() => {
                                  void remove(e.date);
                                }}
                              />
                            </Suspense>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                  {query.hasNextPage ? (
                    <Button
                      className={`${nativeNeutralButtonClass} self-start`}
                      aria-disabled={query.isFetchingNextPage ? 'true' : undefined}
                      onClick={() => {
                        if (!query.isFetchingNextPage) void query.fetchNextPage();
                      }}
                    >
                      {t('screens.body.measurements.more')}
                    </Button>
                  ) : null}
                </section>
              </>
            )}
          </div>
        )}
      </Screen>
    </>
  );
}
