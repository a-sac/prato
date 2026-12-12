import {
  RECURRING_EVERY,
  defaultRecurringQty,
  localIsoDate,
  nextRecurringWeek,
  stepRecurringQty,
} from '@prato/domain';
import type { HouseholdProduct, Product, Recurring } from '@prato/domain';
import { useQuery } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { Minus, Plus, WifiOff } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { nativeNeutralButtonClass } from '@/components/button-classes';
import { Notice, NoticeBox } from '@/components/notice';
import { DelayedLoadingState, EmptyState } from '@/components/states';
import { t, type MessageKey } from '@/i18n';
import { useNowMs } from '@/lib/use-now';
import { useOnline } from '@/lib/use-online';
import { formatQty } from '@/recipes/format';
import { BackLink } from '@/shell/BackLink';
import { Screen } from '@/shell/Screen';
import { aisleLabel, QuickAdd } from '@/shopping/QuickAdd';
import { productListQuery } from '@/shopping/query';
import { canStep, useSetRecurring } from '@/shopping/recurring';
import { useProductIndexState } from '@/shopping/use-product-index';

const r = (key: string, vars?: Record<string, string | number>) =>
  t(`screens.shopping.recurring.${key}` as MessageKey, vars);

const dateFormat = new Intl.DateTimeFormat('pt-PT', {
  day: 'numeric',
  month: 'long',
  timeZone: 'UTC',
});
const formatDay = (iso: string) => dateFormat.format(Date.parse(`${iso}T00:00:00Z`));

interface Item {
  product: Product;
  recurring: Recurring;
}

interface Removed {
  key: string;
  name: string;
  prev: Pick<Recurring, 'everyWeeks' | 'qty'>;
}

const buttonClass = `inline-flex min-h-11 min-w-11 items-center justify-center rounded-input px-3 font-semibold aria-disabled:opacity-50 ${nativeNeutralButtonClass}`;

export function Recorrentes() {
  const { products: api } = useRouter().options.context;
  const online = useOnline();
  const ids = useId();
  const query = useQuery(productListQuery(api));
  const { index, failed: indexFailed, retry: retryIndex } = useProductIndexState(query.data);
  const today = localIsoDate(useNowMs(), 'Europe/Lisbon');
  const save = useSetRecurring(api, today);
  const [error, setError] = useState('');
  const [removed, setRemoved] = useState<Removed[]>([]);
  const undoRefs = useRef(new Map<string, HTMLButtonElement>());
  const lastRemoved = removed[removed.length - 1]?.key;
  const shownRemoved = useRef(0);
  const focusRow = useRef<string | null>(null);
  const rowRefs = useRef(new Map<string, HTMLElement>());

  // After "Desfazer" the restored row's heading takes the focus (the button is gone).
  useEffect(() => {
    const key = focusRow.current;
    if (key && rowRefs.current.has(key)) {
      rowRefs.current.get(key)?.focus();
      focusRow.current = null;
    }
  });

  // "Desfazer" takes the focus right after a removal (the row, and its button, are gone).
  useEffect(() => {
    if (removed.length > shownRemoved.current && lastRemoved) {
      undoRefs.current.get(lastRemoved)?.focus();
    }
    shownRemoved.current = removed.length;
  }, [removed.length, lastRemoved]);

  const items: Item[] = [];
  for (const row of query.data ?? []) {
    const product = index?.products.get(row.key);
    if (row.recurring && product) items.push({ product, recurring: row.recurring });
  }
  items.sort((a, b) => a.product.name.localeCompare(b.product.name, 'pt-PT'));

  async function change(
    key: string,
    next: Pick<Recurring, 'everyWeeks' | 'qty'> | null,
    product?: Product,
  ): Promise<boolean> {
    if (!online) {
      setError(r('needsConnection'));
      return false;
    }
    const prev: HouseholdProduct | undefined = query.data?.find((x) => x.key === key);
    setError('');
    const res = await save.mutateAsync({ key, next, prev, ...(product ? { product } : {}) });
    if (!res.ok) setError(res.error === 'network' ? r('needsConnection') : r('saveFailed'));
    return res.ok;
  }

  async function stop(item: Item) {
    const { everyWeeks, qty } = item.recurring;
    const entry: Removed = {
      key: item.product.key,
      name: item.product.name,
      prev: { everyWeeks, qty },
    };
    // "Desfazer" mounts (and takes the focus) in the same render that removes the row.
    setRemoved((list) => [...list.filter((x) => x.key !== entry.key), entry]);
    const ok = await change(item.product.key, null);
    if (!ok) setRemoved((list) => list.filter((x) => x !== entry));
  }

  async function undo(entry: Removed) {
    setRemoved((list) => list.filter((x) => x.key !== entry.key));
    focusRow.current = entry.key;
    const ok = await change(entry.key, entry.prev);
    if (!ok) setRemoved((list) => [...list, entry]);
  }

  function add(product: Product) {
    setRemoved((list) => list.filter((x) => x.key !== product.key));
    void change(product.key, { everyWeeks: 1, qty: defaultRecurringQty(product) }, product);
  }

  const loadError = query.isError || (indexFailed && !index);
  const loading = !loadError && (query.isPending || !index);
  const sectionId = `${ids}-list`;

  return (
    <>
      <BackLink to="/compras" label={r('back')} />
      <Screen title={r('title')}>
        <p className="mt-1 text-ink-muted">{r('intro')}</p>
        {loadError ? (
          <div className="mt-4 flex flex-col items-start gap-3">
            <Notice tone="danger">{r('loadFailed')}</Notice>
            <button
              type="button"
              className={`${buttonClass} px-4`}
              onClick={() => {
                if (query.isError) void query.refetch();
                retryIndex();
              }}
            >
              {t('states.error.retry')}
            </button>
          </div>
        ) : loading ? (
          <DelayedLoadingState />
        ) : (
          <div className="mt-4 flex flex-col gap-4">
            <h2 id={sectionId} className="sr-only">
              {r('listLabel')}
            </h2>
            {online ? (
              <QuickAdd
                label={r('add')}
                exclude={items.map((i) => i.product.key)}
                onAdd={add}
                api={api}
              />
            ) : (
              <NoticeBox tone="warning" icon={<WifiOff aria-hidden="true" className="size-5" />}>
                {r('needsConnection')}
              </NoticeBox>
            )}
            <Notice tone="danger">{error}</Notice>
            <div role="status">
              {removed.length > 0 ? (
                <ul className="flex flex-col gap-2">
                  {removed.map((entry) => (
                    <li key={entry.key}>
                      <NoticeBox tone="success" className="flex-wrap items-center">
                        <span>{r('stopped', { name: entry.name })}</span>{' '}
                        <button
                          type="button"
                          ref={(el) => {
                            if (el) undoRefs.current.set(entry.key, el);
                            else undoRefs.current.delete(entry.key);
                          }}
                          className={`${buttonClass} ml-2`}
                          aria-disabled={!online}
                          onClick={() => {
                            if (online) void undo(entry);
                          }}
                        >
                          {r('undo')}
                        </button>
                      </NoticeBox>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
            {items.length === 0 ? (
              <EmptyState title={r('emptyTitle')} body={r('emptyBody')} />
            ) : (
              <ul aria-labelledby={sectionId} className="flex flex-col gap-3">
                {items.map((item) => (
                  <RecurringRow
                    key={item.product.key}
                    item={item}
                    headingRef={(el) => {
                      if (el) rowRefs.current.set(item.product.key, el);
                      else rowRefs.current.delete(item.product.key);
                    }}
                    today={today}
                    online={online}
                    onChange={(next) => void change(item.product.key, next)}
                    onStop={() => void stop(item)}
                  />
                ))}
              </ul>
            )}
          </div>
        )}
      </Screen>
    </>
  );
}

function RecurringRow({
  item,
  headingRef,
  today,
  online,
  onChange,
  onStop,
}: {
  item: Item;
  headingRef: (el: HTMLElement | null) => void;
  today: string;
  online: boolean;
  onChange: (next: Pick<Recurring, 'everyWeeks' | 'qty'>) => void;
  onStop: () => void;
}) {
  const id = useId();
  const { product, recurring } = item;
  const { everyWeeks, qty } = recurring;
  const press = (dir: 1 | -1) => {
    if (online && canStep(qty, product.unit, dir)) {
      onChange({ everyWeeks, qty: stepRecurringQty(qty, product.unit, dir) });
    }
  };
  return (
    <li className="rounded-input border border-line bg-surface p-3">
      <div role="group" aria-labelledby={`${id}-name`} className="flex flex-col gap-3">
        <div>
          <h3 id={`${id}-name`} ref={headingRef} tabIndex={-1} className="font-semibold">
            {product.name}
          </h3>
          <p className="text-sm text-ink-muted">{aisleLabel(product.aisle)}</p>
        </div>
        <label className="flex flex-col gap-1 text-sm font-semibold">
          {r('frequency')}
          <select
            value={everyWeeks}
            disabled={!online}
            className="min-h-11 rounded-input border border-field-border bg-surface px-3 text-base font-normal text-ink"
            onChange={(e) => {
              onChange({ everyWeeks: Number(e.target.value) as Recurring['everyWeeks'], qty });
            }}
          >
            {RECURRING_EVERY.map((n) => (
              <option key={n} value={n}>
                {r(`every${String(n)}`)}
              </option>
            ))}
          </select>
        </label>
        {everyWeeks > 1 ? (
          <p className="text-sm text-ink-muted">
            {r('next', { date: formatDay(nextRecurringWeek(recurring, today)) })}
          </p>
        ) : null}
        <div role="group" aria-label={r('quantity')} className="flex items-center gap-2">
          <button
            type="button"
            aria-label={r('decrease', { name: product.name })}
            aria-disabled={!online || !canStep(qty, product.unit, -1)}
            className={buttonClass}
            onClick={() => {
              press(-1);
            }}
          >
            <Minus aria-hidden="true" className="size-5" />
          </button>
          <span aria-live="polite" className="min-w-16 text-center font-semibold">
            {formatQty(qty, product.unit)}
          </span>
          <button
            type="button"
            aria-label={r('increase', { name: product.name })}
            aria-disabled={!online || !canStep(qty, product.unit, 1)}
            className={buttonClass}
            onClick={() => {
              press(1);
            }}
          >
            <Plus aria-hidden="true" className="size-5" />
          </button>
        </div>
        <button
          type="button"
          aria-disabled={!online}
          className={`${buttonClass} self-start px-4`}
          onClick={() => {
            if (online) onStop();
          }}
        >
          {r('stop')}
          <span className="sr-only"> {product.name}</span>
        </button>
      </div>
    </li>
  );
}
