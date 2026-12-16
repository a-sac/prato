import {
  daysBetween,
  localIsoDate,
  parseEuroCents,
  validatePricePoint,
  type Product,
} from '@prato/domain';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams, useRouter } from '@tanstack/react-router';
import { WifiOff } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { nativeNeutralButtonClass } from '@/components/button-classes';
import { Button, TextField } from '@/components/form';
import { Notice, NoticeBox } from '@/components/notice';
import { DelayedLoadingState, EmptyState } from '@/components/states';
import { t, type MessageKey } from '@/i18n';
import { useNowMs } from '@/lib/use-now';
import { useOnline } from '@/lib/use-online';
import { BackLink } from '@/shell/BackLink';
import { Screen } from '@/shell/Screen';
import type { ProductsApi } from '@/shopping/api';
import { QuickAdd } from '@/shopping/QuickAdd';
import { StoresLoadError } from '@/shopping/stores-api';
import type {
  PriceInput,
  PriceSummary,
  StoreProduct,
  StoresApi,
  StoresError,
} from '@/shopping/stores-api';
import { storePricesQuery, storesKey } from '@/shopping/stores-query';

const s = (key: string, vars?: Record<string, string | number>) =>
  t(`screens.shopping.stores.${key}` as MessageKey, vars);

const buttonClass = `inline-flex min-h-11 min-w-11 items-center justify-center rounded-input px-4 font-semibold aria-disabled:opacity-50 ${nativeNeutralButtonClass}`;
const SEP = ' \u00b7 ';
const euro = new Intl.NumberFormat('pt-PT', { style: 'currency', currency: 'EUR' });
const money = (cents: number) => euro.format(cents / 100);
const unitName = (unit: StoreProduct['unit']) => t(`screens.recipes.units.${unit}` as MessageKey);
const longDate = (iso: string) =>
  new Date(`${iso}T12:00:00Z`).toLocaleDateString('pt-PT', {
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  });

function packText(p: Pick<StoreProduct, 'loose' | 'packSize' | 'unit'>): string {
  if (p.loose) return s('loose');
  return s('packText', {
    n: new Intl.NumberFormat('pt-PT').format(p.packSize),
    unit: unitName(p.unit),
  });
}

function seenText(observedOn: string, today: string): string {
  const days = daysBetween(observedOn, today);
  if (days <= 0) return s('seenToday');
  if (days === 1) return s('seenYesterday');
  return s('seenDays', { n: days });
}

function errorText(error: StoresError): string {
  if (error === 'network') return s('needsConnection');
  if (error.code === 'PRODUCT_NOT_FOUND') return s('productNotFound');
  if (error.code === 'STORE_PRODUCT_LIMIT') return s('productLimit');
  if (error.status === 400) return s('badPrice');
  return s('saveFailed');
}

/** A decimal typed with a comma or a dot; `null` when it is not a plain number. */
function parseNumber(text: string): number | null {
  const clean = text.trim().replace(',', '.');
  if (!/^\d+(\.\d+)?$/.test(clean)) return null;
  return Number(clean);
}

/** What an undone deletion needs to put the same regular price back. */
interface Deleted {
  storeId: string;
  product: StoreProduct;
  price: PriceSummary;
  /** Undo re-records a manual price; a Claude, web or receipt price must not become manual. */
  undoable: boolean;
}

export function LojaPrecos() {
  const { id } = useParams({ from: '/_app/compras/lojas/$id' });
  const { stores: api, products } = useRouter().options.context;
  const client = useQueryClient();
  const online = useOnline();
  const query = useQuery(storePricesQuery(api, id));
  const today = localIsoDate(useNowMs(), 'Europe/Lisbon');
  const [deleted, setDeleted] = useState<Deleted[]>([]);
  const [error, setError] = useState('');
  const undoRefs = useRef(new Map<string, HTMLButtonElement>());
  const shown = useRef(0);
  const statusRef = useRef<HTMLDivElement>(null);
  const busy = useRef(new Set<string>());
  const lastItem = deleted[deleted.length - 1];
  const last = lastItem?.undoable ? lastItem.price.pointId : undefined;

  // "Desfazer" takes the focus right after deleting (the row, and its button, are gone).
  useEffect(() => {
    if (deleted.length > shown.current) {
      // A price without "Desfazer" leaves no button to focus: use the status region instead.
      if (last) undoRefs.current.get(last)?.focus();
      else statusRef.current?.focus();
    }
    shown.current = deleted.length;
  }, [deleted.length, last]);

  const refresh = () => client.invalidateQueries({ queryKey: [...storesKey, 'prices', id] });
  const data = query.data;
  const notFound = query.error instanceof StoresLoadError && query.error.status === 404;

  async function remove(product: StoreProduct, price: PriceSummary) {
    if (!online || busy.current.has(price.pointId)) return;
    busy.current.add(price.pointId);
    setError('');
    setDeleted((list) => [
      ...list,
      { storeId: id, product, price, undoable: price.source === 'manual' },
    ]);
    const res = await api.deletePrice(price.pointId).finally(() => {
      busy.current.delete(price.pointId);
    });
    if (!res.ok) {
      setDeleted((list) => list.filter((x) => x.price.pointId !== price.pointId));
      setError(errorText(res.error));
    }
    await refresh();
  }

  async function undo(item: Deleted) {
    if (!online || busy.current.has(item.price.pointId)) return;
    busy.current.add(item.price.pointId);
    setDeleted((list) => list.filter((x) => x !== item));
    const { product, price } = item;
    const res = await api
      .recordPrice({
        storeId: item.storeId,
        key: product.key,
        ...(product.loose ? { loose: true } : { packSize: product.packSize }),
        label: product.label,
        priceCents: price.priceCents,
        observedOn: price.observedOn,
        confirm: true,
      })
      .finally(() => {
        busy.current.delete(item.price.pointId);
      });
    if (!res.ok) {
      setDeleted((list) => [...list, item]);
      setError(errorText(res.error));
    }
    await refresh();
  }

  if (notFound && data === undefined) {
    return (
      <>
        <BackLink to="/compras/lojas" label={s('pricesBack')} />
        <Screen title={s('notFoundTitle')}>
          <p className="mt-4 text-ink-muted">{s('notFoundBody')}</p>
        </Screen>
      </>
    );
  }

  return (
    <>
      <BackLink to="/compras/lojas" label={s('pricesBack')} />
      <Screen title={s('pricesTitle', { store: data?.store.name ?? '' })}>
        {online ? null : (
          <div className="mt-4">
            <NoticeBox tone="warning" icon={<WifiOff aria-hidden="true" className="size-5" />}>
              {s('needsConnection')}
            </NoticeBox>
          </div>
        )}
        {query.isError && data === undefined ? (
          <div className="mt-4 flex flex-col items-start gap-3">
            <Notice tone="danger">{s('pricesLoadFailed')}</Notice>
            <button
              type="button"
              className={buttonClass}
              onClick={() => {
                void query.refetch();
              }}
            >
              {t('states.error.retry')}
            </button>
          </div>
        ) : query.isPending || !data ? (
          <DelayedLoadingState />
        ) : (
          <div className="mt-4 flex flex-col gap-4">
            {query.isError ? <Notice tone="danger">{s('pricesLoadFailed')}</Notice> : null}
            <AddPriceForm
              storeId={id}
              api={api}
              productsApi={products}
              online={online}
              today={today}
              existing={data.products}
              onSaved={refresh}
            />
            <Link to="/compras/talao" search={{ loja: id }} className={`${buttonClass} self-start`}>
              {t('screens.shopping.receipt.link')}
            </Link>
            <Notice tone="danger">{error}</Notice>
            <div role="status" ref={statusRef} tabIndex={-1} className="outline-none">
              {deleted.length > 0 ? (
                <ul className="flex flex-col gap-2">
                  {deleted.map((item) => (
                    <li key={item.price.pointId}>
                      <NoticeBox tone="success" className="flex-wrap items-center">
                        <span>{s('priceDeleted')}</span>{' '}
                        {item.undoable ? (
                          <button
                            type="button"
                            ref={(el) => {
                              if (el) undoRefs.current.set(item.price.pointId, el);
                              else undoRefs.current.delete(item.price.pointId);
                            }}
                            className={`${buttonClass} ml-2`}
                            aria-disabled={!online}
                            onClick={() => void undo(item)}
                          >
                            {s('undo')}
                            <span className="sr-only"> {item.product.name}</span>
                          </button>
                        ) : null}
                      </NoticeBox>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
            {data.products.length === 0 ? (
              <EmptyState title={s('pricesEmptyTitle')} body={s('pricesEmptyBody')} />
            ) : (
              <>
                <h2 id="precos-list" className="sr-only">
                  {s('pricesListLabel')}
                </h2>
                <ul aria-labelledby="precos-list" className="flex flex-col gap-3">
                  {data.products.map((p) => (
                    <PriceRow
                      key={p.storeProductId}
                      product={p}
                      online={online}
                      today={today}
                      onDelete={(price) => void remove(p, price)}
                    />
                  ))}
                </ul>
              </>
            )}
          </div>
        )}
      </Screen>
    </>
  );
}

function PriceRow({
  product,
  online,
  today,
  onDelete,
}: {
  product: StoreProduct;
  online: boolean;
  today: string;
  onDelete: (price: PriceSummary) => void;
}) {
  const price = product.price;
  const title = product.label ? `${product.name} (${product.label})` : product.name;
  return (
    <li className="flex flex-col gap-1 rounded-input border border-line bg-surface p-3">
      <h3 className="font-semibold">{title}</h3>
      <p className="text-ink-muted">{packText(product)}</p>
      {price ? (
        <>
          <p>
            {s('priceLine', {
              price: money(price.priceCents),
              unitPrice: money(price.unitPrice.cents),
              per: s(`per.${price.unitPrice.per}`),
            })}
          </p>
          <p className="text-sm text-ink-muted">
            {[
              seenText(price.observedOn, today),
              ...(price.freshness === 'stale' ? [s('oldPrice')] : []),
              s(`source.${price.source}`),
              s(`confidence.${price.confidence}`),
            ].join(SEP)}
          </p>
          {price.promo ? (
            <p className="text-sm">
              {[
                s('promoUntilLine', { date: longDate(price.promo.until) }),
                money(price.promo.priceCents),
                ...(price.promo.minPacks > 1
                  ? [s('promoMinLine', { n: price.promo.minPacks })]
                  : []),
              ].join(SEP)}
            </p>
          ) : null}
          <div>
            <button
              type="button"
              className={buttonClass}
              aria-disabled={!online}
              onClick={() => {
                if (online) onDelete(price);
              }}
            >
              {s('deletePrice')}
              <span className="sr-only"> {title}</span>
            </button>
          </div>
        </>
      ) : (
        <p className="text-sm text-ink-muted">{s('noPrice')}</p>
      )}
    </li>
  );
}

interface FormErrors {
  product?: string;
  price?: string;
  pack?: string;
  promo?: string;
  form?: string;
}

function AddPriceForm({
  storeId,
  api,
  productsApi,
  online,
  today,
  existing,
  onSaved,
}: {
  storeId: string;
  api: StoresApi;
  productsApi: ProductsApi;
  online: boolean;
  today: string;
  existing: StoreProduct[];
  onSaved: () => Promise<unknown>;
}) {
  const [product, setProduct] = useState<Product | null>(null);
  const [priceText, setPriceText] = useState('');
  const [packTextValue, setPackText] = useState('');
  const [loose, setLoose] = useState(false);
  const [promoUntil, setPromoUntil] = useState('');
  const [promoMin, setPromoMin] = useState('');
  const [errors, setErrors] = useState<FormErrors>({});
  const [jump, setJump] = useState<{ input: PriceInput; previous: PriceSummary | null } | null>(
    null,
  );
  const [saved, setSaved] = useState('');
  const inFlight = useRef(false);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const productBox = useRef<HTMLDivElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  // Picking or changing the product unmounts the control that had the focus: hand it on.
  const moveFocus = useRef<'price' | 'product' | null>(null);

  useEffect(() => {
    if (jump) confirmRef.current?.focus();
  }, [jump]);

  useEffect(() => {
    const target = moveFocus.current;
    if (!target) return;
    moveFocus.current = null;
    const root = target === 'price' ? formRef.current : productBox.current;
    root?.querySelector<HTMLElement>('input:not([type="checkbox"])')?.focus();
  }, [product]);

  function reset() {
    setProduct(null);
    setPriceText('');
    setPackText('');
    setLoose(false);
    setPromoUntil('');
    setPromoMin('');
    setErrors({});
    setJump(null);
  }

  /** Builds the request, or the errors that stop it (the server still validates). */
  function build(): PriceInput | null {
    const next: FormErrors = {};
    if (!product) next.product = s('pickProduct');
    const cents = parseEuroCents(priceText);
    const pack = loose ? undefined : (parseNumber(packTextValue) ?? Number.NaN);
    const hasPromo = promoUntil !== '' || promoMin.trim() !== '';
    // A promo for one pack needs no minimum: an empty field with an end date means 1.
    const min =
      promoMin.trim() === ''
        ? promoUntil !== ''
          ? 1
          : undefined
        : (parseNumber(promoMin) ?? Number.NaN);
    const checked = validatePricePoint(
      {
        priceCents: cents ?? undefined,
        packSize: pack,
        unit: product?.unit ?? 'g',
        loose,
        observedOn: today,
        source: 'manual',
        ...(hasPromo ? { promoUntil: promoUntil || undefined, promoMinPacks: min } : {}),
      },
      { today, previous: null },
    );
    if (!checked.ok) {
      for (const issue of checked.issues ?? []) {
        if (issue.code === 'badPrice') next.price = s('badPrice');
        else if (issue.code === 'badUnitPrice') next.price = s('badUnitPrice');
        else if (issue.code === 'badPack') next.pack = s('badPack');
        else if (issue.code === 'badPromo') {
          const rangeOnly = issue.path === 'promoUntil' && promoUntil !== '' && min !== undefined;
          next.promo = rangeOnly ? s('promoRange') : s('promoBoth');
        } else next.form = s('badPrice');
      }
    }
    // A promo is shown next to the regular price: alone it would be invisible and undeletable.
    if (
      checked.ok &&
      hasPromo &&
      product &&
      !existing.some(
        (e) =>
          e.key === product.key &&
          e.price !== null &&
          (loose ? e.loose : !e.loose && e.packSize === pack),
      )
    ) {
      next.promo = s('promoNeedsRegular');
    }
    setErrors(next);
    if (Object.keys(next).length > 0 || !product || cents === null) return null;
    const input: PriceInput = { storeId, key: product.key, priceCents: cents };
    if (loose) input.loose = true;
    else if (pack !== undefined) input.packSize = pack;
    if (hasPromo && promoUntil !== '' && min !== undefined) {
      input.promoUntil = promoUntil;
      input.promoMinPacks = min;
    }
    return input;
  }

  async function send(input: PriceInput) {
    if (!online || inFlight.current) return;
    inFlight.current = true;
    setSaved('');
    const res = await api.recordPrice(input).finally(() => {
      inFlight.current = false;
    });
    if (res.ok) {
      reset();
      setSaved(s('saved'));
      await onSaved();
    } else if (
      typeof res.error === 'object' &&
      res.error.status === 409 &&
      res.error.code === 'PRICE_JUMP'
    ) {
      setJump({ input, previous: res.previous ?? null });
    } else {
      setJump(null);
      setErrors({ form: errorText(res.error) });
    }
  }

  const promoFilled = promoUntil !== '' || promoMin.trim() !== '';
  // Any edit makes a pending jump notice stale: Confirmar would send the old values.
  const edit = (set: (v: string) => void) => (e: { target: { value: string } }) => {
    setJump(null);
    set(e.target.value);
  };

  return (
    <section
      className="flex flex-col gap-3 rounded-input border border-line bg-surface p-3"
      aria-labelledby="adicionar-preco"
    >
      <h2 id="adicionar-preco" className="font-semibold">
        {s('addPrice')}
      </h2>
      {product ? (
        <div ref={productBox} className="flex flex-wrap items-center gap-2">
          <p className="font-semibold">{s('productChosen', { name: product.name })}</p>
          <button
            type="button"
            className={buttonClass}
            onClick={() => {
              moveFocus.current = 'product';
              setJump(null);
              setProduct(null);
              setPackText('');
            }}
          >
            {s('changeProduct')}
          </button>
        </div>
      ) : online ? (
        <div ref={productBox} className="flex flex-col gap-1">
          <QuickAdd
            label={s('product')}
            exclude={[]}
            onAdd={(p) => {
              moveFocus.current = 'price';
              setProduct(p);
              setErrors((e) => ({ ...e, product: '' }));
            }}
            api={productsApi}
            headingLevel={3}
          />
          <Notice tone="danger">{errors.product}</Notice>
        </div>
      ) : null}
      <form
        ref={formRef}
        noValidate
        className="flex flex-col gap-3"
        aria-labelledby="adicionar-preco"
        onSubmit={(e) => {
          e.preventDefault();
          setJump(null);
          const input = build();
          if (input) void send(input);
        }}
      >
        <TextField
          label={promoFilled ? s('promoPrice') : s('price')}
          {...(promoFilled ? { hint: s('promoPriceHint') } : {})}
          value={priceText}
          error={errors.price}
          inputMode="decimal"
          autoComplete="off"
          disabled={!online}
          onChange={edit(setPriceText)}
        />
        <label className="flex min-h-11 items-center gap-2">
          <input
            type="checkbox"
            className="size-5"
            checked={loose}
            disabled={!online}
            onChange={(e) => {
              setJump(null);
              setLoose(e.target.checked);
            }}
          />
          <span>{s('loose')}</span>
        </label>
        {loose ? null : (
          <TextField
            label={s('packSize', { unit: product ? unitName(product.unit) : unitName('g') })}
            value={packTextValue}
            error={errors.pack}
            inputMode="decimal"
            autoComplete="off"
            disabled={!online}
            onChange={edit(setPackText)}
          />
        )}
        <TextField
          label={s('promoUntil')}
          type="date"
          value={promoUntil}
          error={errors.promo}
          disabled={!online}
          onChange={edit(setPromoUntil)}
        />
        <TextField
          label={s('promoMinPacks')}
          hint={s('promoMinPacksHint')}
          value={promoMin}
          inputMode="numeric"
          autoComplete="off"
          disabled={!online}
          onChange={edit(setPromoMin)}
        />
        {jump ? (
          <NoticeBox tone="warning" className="flex-wrap items-center">
            <span>
              {s('jump', { price: jump.previous ? money(jump.previous.priceCents) : '' })}
            </span>{' '}
            <button
              type="button"
              ref={confirmRef}
              className={`${buttonClass} ml-2`}
              aria-disabled={!online}
              onClick={() => {
                void send({ ...jump.input, confirm: true });
              }}
            >
              {s('confirm')}
            </button>
          </NoticeBox>
        ) : null}
        <Notice tone="danger">{errors.form}</Notice>
        <Notice tone="success">{saved}</Notice>
        <Button type="submit" aria-disabled={!online} className="self-start">
          {s('savePrice')}
        </Button>
      </form>
    </section>
  );
}
