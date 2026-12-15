/**
 * "Custo estimado" card for Compras (spec 064c). Always ranges with a confidence word, never a
 * single exact total (safety 5). Gaps are listed with a way to fill them, never invented.
 */
import { useQuery } from '@tanstack/react-query';
import { Link, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import type { EstimateLine } from '@prato/domain';
import { Button } from '@/components/form';
import { NoticeBox } from '@/components/notice';
import { t } from '@/i18n';
import { useOnline } from '@/lib/use-online';
import { BudgetBar } from './BudgetBar';
import type { Estimate } from './estimate-api';
import { estimateQuery, estimateStamp } from './estimate-query';
import { formatList, formatRange } from './format-money';

const e = (key: string, vars?: Record<string, string | number>) =>
  t(`screens.shopping.estimate.${key}` as Parameters<typeof t>[0], vars);

const MISSING_SHOWN = 5;

function Names({ ids, names }: { ids: readonly string[]; names: Estimate['names'] }) {
  const shown = ids.slice(0, MISSING_SHOWN).map((id) => names[id] ?? '');
  const rest = ids.length - shown.length;
  return <>{formatList(rest > 0 ? [...shown, e('more', { n: rest })] : shown)}</>;
}

function Body({ est }: { est: Estimate }) {
  const name = (id: string) => est.stores.find((s) => s.id === id)?.name ?? est.names[id] ?? '';
  const ref = est.reference;
  const refStore = ref ? est.stores.find((s) => s.id === ref.storeId) : undefined;
  const main = est.settings.mainStoreId;
  const v = est.verdict;
  const cheapestId = v.kind === 'cheapest' ? v.storeId : null;

  let verdictLine: string;
  if (v.kind === 'cheapest') {
    verdictLine = e('cheapest', {
      store: name(v.storeId),
      range: formatRange(v.saving.low, v.saving.high),
    });
  } else if (v.kind === 'similar') {
    verdictLine =
      main && v.storeIds.includes(main)
        ? e('mainAll', { store: name(main) })
        : e('similar', { stores: formatList(v.storeIds.map(name)) });
  } else if (v.reason === 'oneStore') {
    verdictLine = e('oneStore', {
      store: refStore?.name ?? est.stores.find((s) => s.eligible)?.name ?? '',
    });
  } else {
    verdictLine = e('noCompare');
  }

  const missingTarget = ref ? (
    <Link
      to="/compras/lojas/$id"
      params={{ id: ref.storeId }}
      className="flex min-h-11 items-center font-semibold text-primary underline"
    >
      {e('addPrices')}
    </Link>
  ) : (
    <Link
      to="/compras/lojas"
      className="flex min-h-11 items-center font-semibold text-primary underline"
    >
      {e('addPrices')}
    </Link>
  );
  const split = est.split;

  return (
    <>
      {ref && refStore ? (
        <p className="font-semibold">
          {e('storeRange', { store: refStore.name, range: formatRange(ref.low, ref.high) })}
        </p>
      ) : (
        <p>{e('noPrices')}</p>
      )}
      {ref ? <p className="text-ink-muted">{e('disclaimer')}</p> : null}
      <p>{verdictLine}</p>
      <BudgetBar budgetCents={est.settings.budgetCents} reference={ref} budget={est.budget} />
      <details className="rounded-input border border-line bg-surface">
        <summary className="min-h-11 cursor-pointer px-3 py-2.5 font-semibold">
          {e('details')}
        </summary>
        <div className="flex flex-col gap-4 p-3">
          <section aria-labelledby="estimate-per-store" className="flex flex-col gap-2">
            <h3 id="estimate-per-store" className="font-semibold">
              {e('perStore')}
            </h3>
            <ul className="flex flex-col gap-3">
              {est.stores.map((s) => (
                <li key={s.id} className="flex flex-col gap-1">
                  <p className="flex flex-wrap items-center gap-2">
                    <span className="min-w-0 break-words font-bold">{s.name}</span>
                    {s.id === main ? (
                      <span className="rounded-input border border-line px-2 text-sm">
                        {e('main')}
                      </span>
                    ) : null}
                    {s.id === cheapestId ? (
                      <span className="rounded-input border border-line px-2 text-sm">
                        {e('cheaper')}
                      </span>
                    ) : null}
                  </p>
                  {s.eligible ? (
                    <p>
                      {formatRange(s.low, s.high)}
                      <br />
                      {t(
                        `screens.shopping.stores.confidence.${s.confidence}` as Parameters<
                          typeof t
                        >[0],
                      )}
                    </p>
                  ) : (
                    <p>{e('pricedOf', { priced: s.priced, total: est.lines })}</p>
                  )}
                  {s.assumed > 0 && s.eligible ? (
                    <p className="text-ink-muted">
                      {e(s.assumed === 1 ? 'assumed.one' : 'assumed.other', { n: s.assumed })}
                    </p>
                  ) : null}
                  {s.missing > 0 ? (
                    <Link
                      to="/compras/lojas/$id"
                      params={{ id: s.id }}
                      className="flex min-h-11 items-center font-semibold text-primary underline"
                    >
                      {e('addPricesIn', { store: s.name })}
                    </Link>
                  ) : null}
                </li>
              ))}
            </ul>
          </section>
          {split ? (
            <section aria-labelledby="estimate-split" className="flex flex-col gap-1">
              <h3 id="estimate-split" className="font-semibold">
                {e('split.title')}
              </h3>
              {split.moved.length > 0 ? (
                <p>
                  {e('split.moved', {
                    range: formatRange(split.saving.low, split.saving.high),
                    store: name(split.secondary),
                    items: formatList(split.moved.map((id) => est.names[id] ?? '')),
                  })}
                </p>
              ) : null}
              {split.fills.length > 0 ? (
                <p>
                  {e('split.only', {
                    store: name(split.secondary),
                    items: formatList(split.fills.map((id) => est.names[id] ?? '')),
                  })}
                </p>
              ) : null}
              <p>{e('split.rest', { store: name(split.primary) })}</p>
              <p className="text-ink-muted">{e('split.twoStores')}</p>
            </section>
          ) : null}
          {est.missing.length > 0 ? (
            <section aria-labelledby="estimate-missing" className="flex flex-col gap-1">
              <h3 id="estimate-missing" className="font-semibold">
                {refStore ? e('noPriceIn', { store: refStore.name }) : e('noPriceAnywhere')}
              </h3>
              <p>
                {e(est.missing.length === 1 ? 'missing.one' : 'missing.other', {
                  n: est.missing.length,
                })}
              </p>
              <p>
                <Names ids={est.missing} names={est.names} />
              </p>
              {missingTarget}
            </section>
          ) : null}
        </div>
      </details>
    </>
  );
}

export interface StoreTotalCardProps {
  start: string;
  lines: readonly EstimateLine[];
}

export default function StoreTotalCard({ start, lines }: StoreTotalCardProps) {
  const { estimate } = useRouter().options.context;
  const online = useOnline();
  const query = useQuery(estimateQuery(estimate, start, estimateStamp(lines)));
  // A failed refetch under a new key drops the placeholder: keep the last good answer shown.
  const [kept, setKept] = useState<Estimate | undefined>(undefined);
  if (query.data && query.data !== kept) setKept(query.data);
  const est = query.data ?? kept;
  if (!est && !query.isError) return null;
  if (est && (est.lines === 0 || est.stores.length === 0)) return null;
  return (
    <section
      aria-labelledby="estimate-title"
      className="flex flex-col gap-2 rounded-input border border-line bg-surface p-3"
    >
      <h2 id="estimate-title" className="font-bold">
        {e('title')}
      </h2>
      {est && (query.isError || !online) ? (
        <div role="status">
          <NoticeBox tone="info">{e('offline')}</NoticeBox>
        </div>
      ) : null}
      {est ? <Body est={est} /> : null}
      {!est ? (
        <div role="alert">
          <NoticeBox tone="danger" className="flex-col">
            <p>{e('failed')}</p>
            <Button
              className="mt-2"
              onClick={() => {
                void query.refetch();
              }}
            >
              {e('retry')}
            </Button>
          </NoticeBox>
        </div>
      ) : null}
    </section>
  );
}
