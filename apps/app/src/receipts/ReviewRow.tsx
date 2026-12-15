import type { ParsedItem, Product, ReceiptMatch, ReviewRow as DomainRow } from '@prato/domain';
import { useEffect, useRef } from 'react';
import { nativeNeutralButtonClass } from '@/components/button-classes';
import { Notice, NoticeBox } from '@/components/notice';
import { t, type MessageKey } from '@/i18n';
import type { ProductsApi } from '@/shopping/api';
import { QuickAdd } from '@/shopping/QuickAdd';

const r = (key: string, vars?: Record<string, string | number>) =>
  t(`screens.shopping.receipt.${key}` as MessageKey, vars);
const st = (key: string, vars?: Record<string, string | number>) =>
  t(`screens.shopping.stores.${key}` as MessageKey, vars);

const euro = new Intl.NumberFormat('pt-PT', { style: 'currency', currency: 'EUR' });
export const money = (cents: number) => euro.format(cents / 100);
const buttonClass = `inline-flex min-h-11 min-w-11 items-center justify-center rounded-input px-4 font-semibold aria-disabled:opacity-50 ${nativeNeutralButtonClass}`;
const inputClass =
  'min-h-11 w-full rounded-input border border-field-border bg-surface px-3 text-ink';

/** Everything the screen derives for one receipt line. */
export interface RowView {
  id: number;
  item: ParsedItem;
  match: ReceiptMatch;
  row: DomainRow;
  productName: string | null;
  packText: string;
  priceText: string;
  choosing: boolean;
  alreadySaved: boolean;
  /** The price breaks the ×3 rule against the store's current price and is not confirmed yet. */
  jump: { previousCents: number | null } | null;
  looseCount: boolean;
  duplicate: boolean;
  priceValid: boolean;
  packValid: boolean;
  complete: boolean;
}

export interface RowActions {
  tick: (id: number, ticked: boolean) => void;
  price: (id: number, text: string) => void;
  pack: (id: number, text: string) => void;
  suggest: (id: number, index: number) => void;
  pick: (id: number, product: Product) => void;
  choosing: (id: number, on: boolean) => void;
  clear: (id: number) => void;
  confirm: (id: number) => void;
}

const unitName = (unit: string) => t(`screens.recipes.units.${unit}` as MessageKey);

export function ReviewRow({
  view,
  actions,
  productsApi,
  online,
}: {
  view: RowView;
  actions: RowActions;
  productsApi: ProductsApi;
  online: boolean;
}) {
  const { item, row, match } = view;
  const id = view.id;
  const text = row.label;
  const priceRef = useRef<HTMLInputElement>(null);
  const matchRef = useRef<HTMLDivElement>(null);
  const prevKey = useRef(row.key);
  // Picking or clearing the product unmounts the control that had the focus: hand it on.
  useEffect(() => {
    if (prevKey.current === row.key) return;
    const had = prevKey.current !== null;
    prevKey.current = row.key;
    if (!had) priceRef.current?.focus();
    else matchRef.current?.querySelector<HTMLElement>('button, input')?.focus();
  }, [row.key]);

  const detail =
    item.weightG !== null
      ? r('weightLine', {
          kg: new Intl.NumberFormat('pt-PT', { maximumFractionDigits: 3 }).format(
            item.weightG / 1000,
          ),
          price: money(item.unitPriceCents),
        })
      : item.qty > 1
        ? r('qtyLine', { n: item.qty, price: money(item.unitPriceCents) })
        : '';
  const suggestions = match.kind === 'suggested' ? match.suggestions : [];
  const needsProduct = row.ticked && row.key === null;

  return (
    <li className="flex flex-col gap-2 rounded-input border border-line bg-surface p-3">
      <label className="flex min-h-11 items-start gap-3">
        <input
          type="checkbox"
          className="mt-2.5 size-5 shrink-0"
          checked={row.ticked}
          onChange={(e) => {
            actions.tick(id, e.target.checked);
          }}
        />
        <span className="min-w-0 flex-1 break-words">
          <span className="sr-only">{r('tick', { text })}</span>
          <span aria-hidden="true" className="font-semibold">
            {text}
          </span>
          {detail ? <span className="block text-sm text-ink-muted">{detail}</span> : null}
        </span>
      </label>

      <div ref={matchRef} className="flex flex-col gap-2">
        {row.key !== null ? (
          <div className="flex flex-wrap items-center gap-2">
            <p>{r('linked', { name: view.productName ?? '' })}</p>
            <button
              type="button"
              className={buttonClass}
              onClick={() => {
                actions.clear(id);
              }}
            >
              {st('changeProduct')}
              <span className="sr-only"> {text}</span>
            </button>
          </div>
        ) : (
          <>
            {suggestions.map((sug, i) => (
              <div key={sug.key} className="flex flex-wrap items-center gap-2">
                <p>{r('suggestion', { name: sug.name })}</p>
                <button
                  type="button"
                  className={buttonClass}
                  onClick={() => {
                    actions.suggest(id, i);
                  }}
                >
                  {r('thisOne')}
                  <span className="sr-only">{` ${sug.name} · ${text}`}</span>
                </button>
              </div>
            ))}
            {view.choosing && online ? (
              <QuickAdd
                label={`${r('chooseProduct')} · ${text}`}
                exclude={[]}
                onAdd={(p) => {
                  actions.pick(id, p);
                }}
                api={productsApi}
                headingLevel={3}
              />
            ) : (
              <div>
                <button
                  type="button"
                  className={buttonClass}
                  aria-disabled={!online}
                  onClick={() => {
                    if (online) actions.choosing(id, true);
                  }}
                >
                  {r('chooseProduct')}
                  <span className="sr-only"> {text}</span>
                </button>
              </div>
            )}
            {needsProduct ? <p className="text-sm text-ink-muted">{r('chooseHint')}</p> : null}
          </>
        )}
      </div>

      <label className="flex flex-col gap-1.5">
        <span className="font-semibold">
          {r('priceLabel')}
          <span className="sr-only"> {text}</span>
        </span>
        <input
          ref={priceRef}
          type="text"
          inputMode="decimal"
          autoComplete="off"
          className={inputClass}
          value={view.priceText}
          aria-invalid={row.ticked && !view.priceValid ? true : undefined}
          onChange={(e) => {
            actions.price(id, e.target.value);
          }}
        />
      </label>
      {row.ticked && !view.priceValid ? <Notice tone="danger">{st('badPrice')}</Notice> : null}

      {row.key !== null ? (
        row.loose ? (
          <p className="text-ink-muted">{st('loose')}</p>
        ) : (
          <label className="flex flex-col gap-1.5">
            <span className="font-semibold">
              {st('packSize', { unit: unitName(row.unit ?? 'g') })}
              <span className="sr-only"> {text}</span>
            </span>
            <input
              type="text"
              inputMode="decimal"
              autoComplete="off"
              className={inputClass}
              value={view.packText}
              aria-invalid={row.ticked && !view.packValid ? true : undefined}
              onChange={(e) => {
                actions.pack(id, e.target.value);
              }}
            />
          </label>
        )
      ) : null}
      {row.ticked && row.key !== null && !row.loose && !view.packValid ? (
        <Notice tone="danger">{st('badPack')}</Notice>
      ) : null}

      {item.discountCents > 0 ? (
        <NoticeBox tone="info">{r('discount', { amount: money(item.discountCents) })}</NoticeBox>
      ) : null}
      {item.flags.includes('checkLine') ? (
        <NoticeBox tone="warning">{r('checkLine')}</NoticeBox>
      ) : null}
      {row.origin === 'ocr' ? <NoticeBox tone="info">{r('photoRow')}</NoticeBox> : null}
      {view.alreadySaved ? <NoticeBox tone="info">{r('alreadySaved')}</NoticeBox> : null}
      {view.looseCount && row.ticked ? (
        <NoticeBox tone="danger">{r('looseCount')}</NoticeBox>
      ) : null}
      {view.duplicate && row.ticked ? <NoticeBox tone="warning">{r('duplicate')}</NoticeBox> : null}
      {view.jump && row.ticked ? (
        <NoticeBox tone="warning" className="flex-wrap items-center">
          <span>
            {r('jump', {
              price: view.jump.previousCents === null ? '' : money(view.jump.previousCents),
            })}
          </span>{' '}
          <button
            type="button"
            className={`${buttonClass} ml-2`}
            onClick={() => {
              actions.confirm(id);
            }}
          >
            {st('confirm')}
            <span className="sr-only"> {text}</span>
          </button>
        </NoticeBox>
      ) : null}
    </li>
  );
}
