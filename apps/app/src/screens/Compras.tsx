import { basketLines, defaultListWeek, listSections, localIsoDate, weekStart } from '@prato/domain';
import type { HouseholdProduct, IsoDate, ListItem, Product } from '@prato/domain';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useRouter } from '@tanstack/react-router';
import { ChevronRight, ReceiptText, Repeat, Store as StoreIcon } from 'lucide-react';
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { SectionStatus } from '@/context/SectionStatus';
import { Button } from '@/components/form';
import { Notice, NoticeBox } from '@/components/notice';
import { DelayedLoadingState, EmptyState, ErrorState } from '@/components/states';
import { t, type MessageKey } from '@/i18n';
import { cn } from '@/lib/utils';
import { useNowMs } from '@/lib/use-now';
import { useOnline } from '@/lib/use-online';
import { Screen } from '@/shell/Screen';
import { AisleSection } from '@/shopping/AisleSection';
import { aisleLabel, QuickAdd } from '@/shopping/QuickAdd';
import { meQuery } from '@/auth/session';
import { shoppingKey, shoppingQuery } from '@/shopping/list-query';
import { productListQuery } from '@/shopping/query';
import { storeListQuery } from '@/shopping/stores-query';
import { SeasonalCard } from '@/shopping/SeasonalCard';
import { useSeasonalDismissed, useSeasonalSuggestion } from '@/shopping/seasonal';
import { overlayItems, useListSync, useListSyncState } from '@/shopping/sync';

// The estimate card is a lazy chunk, loaded only when it shows (064c).
const StoreTotalCard = lazy(() => import('@/shopping/StoreTotalCard'));

const s = (key: string, vars?: Record<string, string | number>) =>
  t(`screens.shopping.${key}` as MessageKey, vars);

const primaryClass =
  'flex min-h-11 w-full items-center justify-center rounded-input bg-primary px-4 font-semibold text-on-primary aria-disabled:opacity-70';
const secondaryClass =
  'flex min-h-11 w-full items-center justify-center rounded-input border border-line bg-surface px-4 font-semibold text-ink';

type Status = { tone: 'info' | 'danger' | 'warning'; text: string } | null;

export function Compras() {
  const { shopping: api, products, stores, offline, auth } = useRouter().options.context;
  const client = useQueryClient();
  const online = useOnline();
  const me = useQuery(meQuery(auth)).data;
  const householdId = me?.household?.id;
  const userId = me?.userId;
  const sync = useListSync(api, client, offline);
  const syncState = useListSyncState(sync);
  const query = useQuery(
    shoppingQuery(api, sync.busy, () =>
      householdId && userId ? sync.loadSnapshot(householdId, userId) : Promise.resolve(null),
    ),
  );
  const keptProducts = useMemo(
    () =>
      householdId && userId
        ? {
            load: () => offline.loadProducts(householdId, userId),
            save: (rows: readonly HouseholdProduct[]) => {
              sync.saveProducts(householdId, userId, rows);
            },
          }
        : undefined,
    [offline, sync, householdId, userId],
  );
  const productRows = useQuery(productListQuery(products, keptProducts));
  // The queue and the last snapshot are kept per household for offline use (042f).
  useEffect(() => {
    if (householdId && userId) void sync.hydrate(householdId, userId);
  }, [householdId, userId, sync]);
  const answer = query.data;
  useEffect(() => {
    if (answer && householdId && userId) sync.saveSnapshot(answer);
  }, [answer, householdId, userId, sync]);
  const nowMs = useNowMs();
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [chosen, setChosen] = useState<IsoDate | null>(null);
  const [making, setMaking] = useState(false);
  const [status, setStatus] = useState<Status>(null);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [undo, setUndo] = useState<{ text: string; run: () => void } | null>(null);
  const undoRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const selectRef = useRef<HTMLButtonElement>(null);
  const restoreSelectFocus = useRef(false);
  // Keep keyboard focus on a live element across select-mode transitions.
  useEffect(() => {
    if (selecting) {
      const first = listRef.current?.querySelector<HTMLElement>('input[type="checkbox"]');
      (first ?? barRef.current)?.focus();
    } else if (restoreSelectFocus.current) {
      restoreSelectFocus.current = false;
      selectRef.current?.focus();
    }
  }, [selecting]);
  useEffect(() => {
    if (undo) undoRef.current?.focus();
  }, [undo]);
  const ignored = syncState.ignored;
  useEffect(() => {
    if (!ignored) return;
    const id = setTimeout(() => {
      sync.dismissIgnored();
    }, 6_000);
    return () => {
      clearTimeout(id);
    };
  }, [ignored, sync]);

  const data = query.data;
  // The default week is pinned on first data: a poll must not swap the list under the shopper.
  const [pinned, setPinned] = useState<IsoDate | null>(null);
  if (data && pinned === null) setPinned(defaultListWeek(data.weeks));
  const wanted = chosen ?? pinned;
  const start = data
    ? wanted && data.weeks.some((w) => w.start === wanted)
      ? wanted
      : defaultListWeek(data.weeks)
    : null;
  const week = data?.weeks.find((w) => w.start === start);

  const view = useMemo(() => {
    if (!data || !start) return null;
    const now = Math.max(sync.now(), nowMs);
    const items = overlayItems(data, syncState.pending, sync.product, now);
    return listSections(items, start, localIsoDate(now, 'Europe/Lisbon'));
  }, [data, start, syncState.pending, sync, nowMs]);

  // The estimate follows the server's list (not the optimistic overlay): it refetches once a
  // write has landed, and a check-off (cart or not, same lines) does not refetch.
  const basket = useMemo(() => {
    if (!data || !start) return [];
    const now = Math.max(sync.now(), nowMs);
    const items = overlayItems(data, [], sync.product, now);
    return basketLines(items, start, localIsoDate(now, 'Europe/Lisbon'));
  }, [data, start, sync, nowMs]);
  const storeList = useQuery(storeListQuery(stores));
  const hasStores = (storeList.data?.length ?? 0) > 0;

  const openKeys = useMemo(
    () => (view ? [...view.aisles.flatMap((a) => a.items), ...view.toCheck].map((i) => i.key) : []),
    [view],
  );
  const { dismissed, dismiss: dismissSeasonal } = useSeasonalDismissed(start);
  // Spec 047b AC5: past weeks show no card. The server's weeks can lag a screen left open, so the
  // current week comes from the clock.
  const currentWeek = weekStart(localIsoDate(Math.max(sync.now(), nowMs), 'Europe/Lisbon'));
  const seasonal = useSeasonalSuggestion({
    enabled: !!data && !!start && !selecting && !dismissed && start >= currentWeek,
    week: start,
    rows: productRows.data,
    onList: openKeys,
  });
  const pickerRef = useRef<HTMLDivElement>(null);
  // Spec 047b AC7: after either card action focus lands on the list heading (the week group when
  // the list is empty). Done after the card is gone, so the focus is not lost with it.
  const focusAfter = useRef(false);
  useEffect(() => {
    if (!focusAfter.current || seasonal) return;
    focusAfter.current = false;
    const heading = listRef.current?.querySelector<HTMLElement>('h2');
    (heading ?? pickerRef.current)?.focus();
  }, [seasonal, view]);

  if (query.isError && !data) {
    return (
      <ErrorState
        onRetry={() => {
          void query.refetch();
        }}
      />
    );
  }
  if (!data || !view || !start || !week) {
    return (
      <Screen title={t('nav.shopping')}>
        <DelayedLoadingState />
      </Screen>
    );
  }

  const toggle = (item: ListItem) => {
    sync.setChecked(item.id, !item.checked);
  };
  const backToList = (item: ListItem) => {
    sync.setAtHome(item.id, false);
    offerUndo(s('backed', { name: item.name }), () => {
      sync.setAtHome(item.id, true);
    });
  };
  /** Every action happens at once; the offer re-sends the inverse on the same ids (ADR-080/081). */
  function offerUndo(text: string, run: () => void) {
    setStatus(null);
    setUndo({
      text,
      run: () => {
        run();
        setUndo(null);
      },
    });
  }
  const selectable = [...view.aisles.flatMap((a) => a.items), ...view.toCheck, ...view.cart];
  const chosenItems = selectable.filter((i) => selected.has(i.id));
  const endSelecting = () => {
    setSelecting(false);
    setSelected(new Set());
  };
  const onSelect = (item: ListItem) => {
    setSelected((cur) => {
      const next = new Set(cur);
      if (!next.delete(item.id)) next.add(item.id);
      return next;
    });
  };
  const count = (n: number, base: string, name: string) =>
    s(n === 1 ? `${base}.one` : `${base}.other`, { name, n });
  const act = (kind: 'atHome' | 'remove', list: readonly ListItem[], text: string) => {
    if (list.length === 0) return;
    const ids = list.map((i) => i.id);
    sync.setMany(kind, ids, true);
    offerUndo(text, () => {
      sync.setMany(kind, ids, false);
    });
    endSelecting();
  };
  const clearCart = () => {
    act('remove', view.cart, s('cartCleared'));
  };
  const add = (product: Product) => {
    sync.addProduct(product);
    setStatus({ tone: 'info', text: s('added', { name: product.name }) });
  };

  async function generate(rev: number | null) {
    if (making || !start) return;
    if (!online) {
      setStatus({ tone: 'warning', text: s('needsConnection') });
      return;
    }
    setMaking(true);
    setStatus({ tone: 'info', text: s('making') });
    const res = await api.generate(start, rev);
    // Gone (screen left or identity changed): the answer belongs to a screen that no longer exists.
    if (!mounted.current) return;
    setMaking(false);
    if (res.ok) {
      void client.cancelQueries({ queryKey: shoppingKey });
      client.setQueryData(shoppingKey, res.body);
      setStatus({ tone: 'info', text: rev === null ? '' : s('refreshed') });
    } else if (res.error === 'network') {
      setStatus({ tone: 'warning', text: s('needsConnection') });
    } else if (res.error.code === 'LIST_STALE') {
      void client.invalidateQueries({ queryKey: shoppingKey });
      setStatus({ tone: 'warning', text: s('stale') });
    } else {
      setStatus({ tone: 'danger', text: s('failed') });
    }
  }

  const visible =
    view.aisles.length + view.toCheck.length + view.cart.length + view.atHome.length > 0;
  const hasList = week.list !== null;

  return (
    <Screen title={t('nav.shopping')}>
      <div
        ref={pickerRef}
        tabIndex={-1}
        role="group"
        aria-label={t('screens.week.pickWeek')}
        className="mt-2 flex gap-2 outline-none"
      >
        {data.weeks.map((w, i) => (
          <button
            key={w.start}
            type="button"
            aria-pressed={start === w.start}
            onClick={() => {
              setChosen(w.start);
              setStatus(null);
            }}
            className={cn(
              'min-h-11 min-w-11 rounded-input border px-3 font-semibold',
              start === w.start
                ? 'border-primary bg-primary text-on-primary'
                : 'border-line bg-surface text-ink',
            )}
          >
            {t(i === 0 ? 'screens.week.thisWeek' : 'screens.week.nextWeek')}
          </button>
        ))}
      </div>

      <div role="status" aria-live="polite" className="flex flex-col gap-2">
        {status?.tone === 'info' && status.text ? (
          <NoticeBox tone="info">{status.text}</NoticeBox>
        ) : null}
        {syncState.ignored ? <NoticeBox tone="info">{s('syncIgnored')}</NoticeBox> : null}
        {!online ? <NoticeBox tone="info">{s('offline')}</NoticeBox> : null}
        {syncState.pending.length > 0 ? (
          <NoticeBox tone="info">{s('pending', { n: syncState.pending.length })}</NoticeBox>
        ) : null}
        {week.list?.weekChanged ? (
          <NoticeBox tone="info" className="flex-col">
            <p>{s('weekChanged')}</p>
            <Button
              aria-disabled={making}
              className="mt-2"
              onClick={() => {
                void generate(week.list?.rev ?? null);
              }}
            >
              {s('refreshList')}
            </Button>
          </NoticeBox>
        ) : null}
      </div>
      <SectionStatus
        notice={undo ? { kind: 'saved' } : { kind: 'idle' }}
        undo={undo ? { text: undo.text, onUndo: undo.run } : null}
        undoRef={undoRef}
      />
      <Notice tone="warning">{status?.tone === 'warning' ? status.text : ''}</Notice>
      <Notice tone="danger">
        {status?.tone === 'danger' ? status.text : syncState.failed ? s('failed') : ''}
      </Notice>

      {!hasList ? (
        <div className="flex flex-col gap-2">
          {week.status === 'proposta' ? (
            <p className="text-ink-muted">{s('notApprovedHint')}</p>
          ) : null}
          {week.status === 'none' ? <p className="text-ink-muted">{s('noWeekHint')}</p> : null}
          {week.status === 'none' ? (
            <>
              <Link to="/semana" className={primaryClass}>
                {s('goToWeek')}
              </Link>
              <button
                type="button"
                aria-disabled={making}
                onClick={() => {
                  void generate(null);
                }}
                className={secondaryClass}
              >
                {s('makeListAnyway')}
              </button>
            </>
          ) : (
            <Button
              aria-disabled={making}
              onClick={() => {
                void generate(null);
              }}
            >
              {week.status === 'aprovada' ? s('makeList') : s('makeListAnyway')}
            </Button>
          )}
        </div>
      ) : null}

      {!selecting && basket.length > 0 && hasStores ? (
        <Suspense fallback={null}>
          <StoreTotalCard start={start} lines={basket} />
        </Suspense>
      ) : null}

      <QuickAdd
        label={s('addLabel')}
        exclude={openKeys}
        onAdd={add}
        api={products}
        kept={keptProducts}
        headingLevel={2}
      />

      {seasonal && !selecting ? (
        <SeasonalCard
          phrase={seasonal.suggestion.phrase}
          product={seasonal.product}
          onAdd={() => {
            focusAfter.current = true;
            // One card per week: once added, the next-ranked item must not take its place.
            dismissSeasonal(start);
            add(seasonal.product);
          }}
          onDismiss={() => {
            focusAfter.current = true;
            dismissSeasonal(start);
            setStatus({ tone: 'info', text: s('seasonal.dismissed') });
          }}
        />
      ) : null}

      {visible && !selecting && selectable.length > 0 ? (
        <button
          ref={selectRef}
          type="button"
          onClick={() => {
            setSelecting(true);
          }}
          className="min-h-11 self-start rounded-input border border-line bg-surface px-4 font-semibold"
        >
          {s('select')}
        </button>
      ) : null}

      {!visible ? (
        <EmptyState title={s('emptyTitle')} body={s('emptyBody')} />
      ) : (
        <div ref={listRef} tabIndex={-1} className="flex flex-col gap-4 outline-none">
          {view.aisles.map((a) => (
            <AisleSection
              key={a.aisle}
              title={aisleLabel(a.aisle)}
              items={a.items}
              recipes={data.recipes}
              onToggle={toggle}
              selection={selecting ? { selected, onSelect } : undefined}
            />
          ))}
          {view.toCheck.length > 0 ? (
            <AisleSection
              title={s('toCheck')}
              hint={s('toCheckHint')}
              items={view.toCheck}
              recipes={data.recipes}
              onToggle={toggle}
              selection={selecting ? { selected, onSelect } : undefined}
            />
          ) : null}
          {view.cart.length > 0 ? (
            <AisleSection
              title={s('cart')}
              items={view.cart}
              recipes={data.recipes}
              onToggle={toggle}
              selection={selecting ? { selected, onSelect } : undefined}
              action={
                selecting ? undefined : (
                  <button
                    type="button"
                    onClick={clearCart}
                    className="min-h-11 rounded-input border border-line bg-surface px-3 font-semibold"
                  >
                    {s('clearCart')}
                  </button>
                )
              }
            />
          ) : null}
          {view.atHome.length > 0 ? (
            <details className="rounded-input border border-line bg-surface">
              <summary className="min-h-11 cursor-pointer px-3 py-2.5 font-semibold">
                {s(view.atHome.length === 1 ? 'atHome.one' : 'atHome.other', {
                  n: view.atHome.length,
                })}
              </summary>
              <ul className="flex flex-col gap-2 p-3">
                {view.atHome.map((i) => (
                  <li key={i.id} className="flex min-h-11 items-center justify-between gap-2">
                    <span className="min-w-0 break-words font-bold">{i.name}</span>
                    <button
                      type="button"
                      onClick={() => {
                        backToList(i);
                      }}
                      className="min-h-11 min-w-11 rounded-input border border-line bg-surface px-3 font-semibold"
                    >
                      {s('backToList', { name: i.name })}
                    </button>
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </div>
      )}

      {selecting ? (
        <div
          ref={barRef}
          tabIndex={-1}
          role="group"
          aria-label={s('actionBar')}
          className="sticky outline-none bottom-[calc(var(--prato-nav-offset)+0.5rem)] z-10 flex flex-col gap-2 rounded-input border border-line bg-surface p-3 shadow-lg"
        >
          <p role="status" className="font-semibold">
            {s(chosenItems.length === 1 ? 'selected.one' : 'selected.other', {
              n: chosenItems.length,
            })}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              aria-disabled={chosenItems.length === 0}
              onClick={() => {
                act(
                  'atHome',
                  chosenItems,
                  count(chosenItems.length, 'movedAtHome', chosenItems[0]?.name ?? ''),
                );
              }}
            >
              {s('markAtHome')}
            </Button>
            <Button
              aria-disabled={chosenItems.length === 0}
              className="border border-line bg-surface text-ink"
              onClick={() => {
                act(
                  'remove',
                  chosenItems,
                  count(chosenItems.length, 'deleted', chosenItems[0]?.name ?? ''),
                );
              }}
            >
              {s('delete')}
            </Button>
            <Button
              className="border border-line bg-surface text-ink"
              onClick={() => {
                restoreSelectFocus.current = true;
                endSelecting();
              }}
            >
              {s('cancel')}
            </Button>
          </div>
        </div>
      ) : null}

      <Link
        to="/compras/recorrentes"
        className="flex min-h-11 items-center gap-3 rounded-input border border-line bg-surface px-3 py-2 font-semibold"
      >
        <Repeat aria-hidden="true" className="size-5 shrink-0 text-ink-muted" />
        <span className="flex-1">{t('screens.shopping.recurring.link')}</span>
        <ChevronRight aria-hidden="true" className="size-5 shrink-0 text-ink-muted" />
      </Link>
      <Link
        to="/compras/lojas"
        className="flex min-h-11 items-center gap-3 rounded-input border border-line bg-surface px-3 py-2 font-semibold"
      >
        <StoreIcon aria-hidden="true" className="size-5 shrink-0 text-ink-muted" />
        <span className="flex-1">{t('screens.shopping.stores.link')}</span>
        <ChevronRight aria-hidden="true" className="size-5 shrink-0 text-ink-muted" />
      </Link>
      <Link
        to="/compras/talao"
        className="flex min-h-11 items-center gap-3 rounded-input border border-line bg-surface px-3 py-2 font-semibold"
      >
        <ReceiptText aria-hidden="true" className="size-5 shrink-0 text-ink-muted" />
        <span className="flex-1">{t('screens.shopping.receipt.link')}</span>
        <ChevronRight aria-hidden="true" className="size-5 shrink-0 text-ink-muted" />
      </Link>
    </Screen>
  );
}
