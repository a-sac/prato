import {
  addDays,
  guessStore,
  localIsoDate,
  loosePackSize,
  parseEuroCents,
  parseReceipt,
  priceJump,
  rowFromItem,
  suggestMatch,
  toReceiptPoints,
  unitPrice,
  type ParsedReceipt,
  type Product,
  type ReceiptStoreProduct,
  type ReviewRow as DomainRow,
} from '@prato/domain';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useRouter, useSearch } from '@tanstack/react-router';
import { Camera, FileUp, WifiOff } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { nativeNeutralButtonClass } from '@/components/button-classes';
import { Button, SelectField, TextField } from '@/components/form';
import { Notice, NoticeBox } from '@/components/notice';
import { DelayedLoadingState } from '@/components/states';
import { t, type MessageKey } from '@/i18n';
import { useNowMs } from '@/lib/use-now';
import { useOnline } from '@/lib/use-online';
import { extractReceipt, ExtractError, type ExtractProgress } from '@/receipts/extract';
import type { FilledLabel } from '@/receipts/receipt-api';
import { money, ReviewRow, type RowActions, type RowView } from '@/receipts/ReviewRow';
import { BackLink } from '@/shell/BackLink';
import { Screen } from '@/shell/Screen';
import { productListQuery } from '@/shopping/query';
import { storeListQuery, storePricesQuery, storesKey } from '@/shopping/stores-query';
import { useProductIndexState } from '@/shopping/use-product-index';

const r = (key: string, vars?: Record<string, string | number>) =>
  t(`screens.shopping.receipt.${key}` as MessageKey, vars);

const MAX_AGE_DAYS = 730;
const buttonClass = `inline-flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-input px-4 font-semibold aria-disabled:opacity-50 ${nativeNeutralButtonClass}`;
const pickClass = `${buttonClass} cursor-pointer focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-primary`;

type Phase = 'pick' | 'reading' | 'review' | 'saving' | 'saved';

/** What the person changed on one line; everything else is derived from the parsed receipt. */
interface Edit {
  ticked?: boolean;
  /** `null` clears a remembered or suggested product. */
  picked?: { key: string; name: string; unit: 'g' | 'ml' | 'unit'; packSize: number | null } | null;
  packText?: string;
  priceText?: string;
  choosing?: boolean;
  confirmed?: boolean;
  /** A 409 `PRICE_JUMP` from the server: the price it differs from. */
  serverJump?: number | null;
}

interface Saved {
  pointIds: string[];
  filledLabels: FilledLabel[];
  n: number;
  storeId: string;
  storeName: string;
}

const centsText = (c: number) => (c / 100).toFixed(2).replace('.', ',');
const packNumber = (text: string): number | null => {
  const clean = text.trim().replace(',', '.');
  if (!/^\d+(\.\d+)?$/.test(clean)) return null;
  const n = Number(clean);
  return n > 0 ? n : null;
};

export function Talao() {
  const { loja } = useSearch({ from: '/_app/compras/talao' });
  const { stores, products, receipts } = useRouter().options.context;
  const client = useQueryClient();
  const online = useOnline();
  const today = localIsoDate(useNowMs(), 'Europe/Lisbon');

  const [phase, setPhase] = useState<Phase>('pick');
  const [progress, setProgress] = useState<ExtractProgress>({ phase: 'pdf', pct: 0 });
  const [photo, setPhoto] = useState(false);
  const [pickError, setPickError] = useState('');
  const [message, setMessage] = useState('');
  const [saveError, setSaveError] = useState('');
  const [parsed, setParsed] = useState<{ receipt: ParsedReceipt; origin: 'pdf' | 'ocr' } | null>(
    null,
  );
  const [storeChoice, setStoreChoice] = useState<string | null>(null);
  const [dateText, setDateText] = useState<string | null>(null);
  const [edits, setEdits] = useState<Record<number, Edit>>({});
  const [saved, setSaved] = useState<Saved | null>(null);
  const alive = useRef(true);
  const readToken = useRef(0);
  const reviewRef = useRef<HTMLHeadingElement>(null);
  const undoRef = useRef<HTMLButtonElement>(null);
  const statusRef = useRef<HTMLDivElement>(null);
  const busy = useRef(false);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const storeList = useQuery(storeListQuery(stores));
  const storeRows = storeList.data;
  const storeId =
    storeChoice ??
    (storeRows?.some((x) => x.id === loja) ? loja : undefined) ??
    (parsed && storeRows ? guessStore(parsed.receipt.header, storeRows)?.id : undefined) ??
    '';
  const prices = useQuery({ ...storePricesQuery(stores, storeId), enabled: storeId !== '' });
  const productRows = useQuery(productListQuery(products));
  const { index, failed: indexFailed } = useProductIndexState(productRows.data);

  const date = dateText ?? parsed?.receipt.date ?? today;
  const dateError =
    date > today ? r('future') : date < addDays(today, -MAX_AGE_DAYS) ? r('tooOld') : '';

  const storeProducts = useMemo<ReceiptStoreProduct[]>(
    () =>
      (prices.data?.products ?? []).map((p) => ({
        storeId,
        key: p.key,
        unit: p.unit,
        packSize: p.packSize,
        loose: p.loose,
        archived: false,
        label: p.label,
      })),
    [prices.data, storeId],
  );
  const pricesReady = storeId === '' || !prices.isPending;

  const built = useMemo(() => {
    if (!parsed || !index || !pricesReady) return null;
    const current = prices.data?.products ?? [];
    const items = parsed.receipt.items.map((item) => {
      const match = suggestMatch(item, { index, storeProducts, storeId, today });
      const base = rowFromItem(item, match, parsed.origin);
      const e = edits[item.line] ?? {};
      const picked = e.picked;
      const remembered = match.kind === 'remembered' ? match : null;
      const key = picked === undefined ? base.key : (picked?.key ?? null);
      const unit = picked === undefined ? base.unit : (picked?.unit ?? null);
      const productName =
        picked === undefined
          ? (current.find((p) => p.key === remembered?.key)?.name ?? null)
          : (picked?.name ?? null);
      const initialPack =
        picked === undefined
          ? base.packSize === null
            ? ''
            : String(base.packSize).replace('.', ',')
          : picked?.packSize == null
            ? ''
            : String(picked.packSize).replace('.', ',');
      const packText = e.packText ?? initialPack;
      const priceText = e.priceText ?? centsText(item.unitPriceCents);
      const loose = base.loose;
      const priceCents = parseEuroCents(priceText);
      const packSize = loose ? null : packNumber(packText);
      const existing = current.find(
        (p) => p.key === key && p.loose === loose && (loose || p.packSize === packSize) && p.price,
      );
      const ep = existing?.price;
      const alreadySaved =
        key !== null &&
        priceCents !== null &&
        ep?.priceCents === priceCents &&
        ep.observedOn === date &&
        ep.source === 'receipt';
      const row: DomainRow = {
        ...base,
        ticked: e.ticked ?? (picked ? !alreadySaved : base.ticked && !alreadySaved),
        key,
        unit,
        packSize,
        priceCents,
        priceEdited: e.priceText !== undefined,
      };
      return { item, match, e, row, productName, packText, priceText, existing, alreadySaved };
    });
    const ok = dateError === '';
    const points = toReceiptPoints(
      items.map((i) => i.row),
      storeId,
      ok ? date : today,
    );
    return { items, points };
  }, [
    parsed,
    index,
    pricesReady,
    prices.data,
    storeProducts,
    storeId,
    today,
    edits,
    date,
    dateError,
  ]);

  const views = useMemo<RowView[]>(() => {
    if (!built) return [];
    const dup = new Set(built.points.duplicates);
    const skipped = new Set(built.points.skipped);
    return built.items.map((i, n) => {
      const { row, e } = i;
      const priceValid = row.priceCents !== null && row.priceCents > 0;
      const packValid = row.loose || row.packSize !== null;
      const looseCount = row.loose && row.unit === 'unit';
      let jump: RowView['jump'] = null;
      if (e.confirmed !== true) {
        if (e.serverJump !== undefined) jump = { previousCents: e.serverJump };
        else if (
          row.key !== null &&
          row.unit !== null &&
          row.priceCents !== null &&
          packValid &&
          i.existing?.price
        ) {
          const next = unitPrice({
            priceCents: row.priceCents,
            packSize: row.loose ? loosePackSize(row.unit) : (row.packSize ?? 1),
            unit: row.unit,
            loose: row.loose,
          });
          if (priceJump(i.existing.price.unitPrice, next)) {
            jump = { previousCents: i.existing.price.priceCents };
          }
        }
      }
      const duplicate = dup.has(n);
      const complete =
        row.key !== null &&
        priceValid &&
        packValid &&
        !looseCount &&
        !duplicate &&
        !skipped.has(n) &&
        jump === null;
      return {
        id: i.item.line,
        item: i.item,
        match: i.match,
        row,
        productName: i.productName,
        packText: i.packText,
        priceText: i.priceText,
        choosing: i.e.choosing === true,
        alreadySaved: i.alreadySaved,
        jump,
        looseCount,
        duplicate,
        priceValid,
        packValid,
        complete,
      };
    });
  }, [built]);

  const tickedViews = views.filter((v) => v.row.ticked);
  const canSave =
    online &&
    phase === 'review' &&
    storeId !== '' &&
    dateError === '' &&
    tickedViews.length > 0 &&
    tickedViews.every((v) => v.complete);
  const n = built?.points.points.length ?? 0;
  const saving = phase === 'saving';

  useEffect(() => {
    if (phase === 'review') reviewRef.current?.focus();
    if (phase === 'saved') undoRef.current?.focus();
  }, [phase]);

  const setEdit = (id: number, patch: Edit) => {
    setEdits((all) => ({ ...all, [id]: { ...all[id], ...patch } }));
  };
  // A price or pack change makes an earlier "Confirmar" or server jump stale.
  const stale: Edit = { confirmed: false };
  const clearJump = (id: number, patch: Edit) => {
    setEdits((all) => {
      const rest: Edit = { ...all[id] };
      delete rest.serverJump;
      return { ...all, [id]: { ...rest, ...stale, ...patch } };
    });
  };

  const actions: RowActions = {
    tick: (id, ticked) => {
      setEdit(id, { ticked });
    },
    price: (id, text) => {
      clearJump(id, { priceText: text });
    },
    pack: (id, text) => {
      clearJump(id, { packText: text });
    },
    suggest: (id, i) => {
      const view = views.find((v) => v.id === id);
      const sug = view?.match.kind === 'suggested' ? view.match.suggestions[i] : undefined;
      if (!sug) return;
      clearJump(id, {
        picked: { key: sug.key, name: sug.name, unit: sug.unit, packSize: sug.packSize },
        ticked: true,
        choosing: false,
      });
    },
    pick: (id, product: Product) => {
      clearJump(id, {
        picked: { key: product.key, name: product.name, unit: product.unit, packSize: null },
        packText: '',
        ticked: true,
        choosing: false,
      });
    },
    choosing: (id, on) => {
      setEdit(id, { choosing: on });
    },
    clear: (id) => {
      clearJump(id, { picked: null, ticked: false, choosing: false, packText: '' });
    },
    confirm: (id) => {
      setEdit(id, { confirmed: true });
    },
  };

  function reset(text: string) {
    readToken.current++;
    setParsed(null);
    setEdits({});
    setStoreChoice(null);
    setDateText(null);
    setSaved(null);
    setSaveError('');
    setPickError('');
    setMessage(text);
    setPhase('pick');
  }

  async function read(file: File) {
    if (!online) return;
    const token = ++readToken.current;
    setPickError('');
    setMessage('');
    setPhoto(file.type.startsWith('image/'));
    setProgress({ phase: 'pdf', pct: 0 });
    setPhase('reading');
    try {
      const result = await extractReceipt(file, (p) => {
        if (alive.current && readToken.current === token) setProgress(p);
      });
      if (!alive.current || readToken.current !== token) return;
      const receipt = parseReceipt(result.lines, today);
      if (receipt.items.length === 0) {
        setPickError(r('noItems'));
        setPhase('pick');
        return;
      }
      setEdits({});
      setStoreChoice(null);
      setDateText(null);
      setParsed({ receipt, origin: result.source === 'ocr' ? 'ocr' : 'pdf' });
      setPhase('review');
    } catch (e) {
      if (!alive.current || readToken.current !== token) return;
      const code = e instanceof ExtractError ? e.code : 'unreadable';
      setPickError(
        code === 'not-supported'
          ? r('notSupported')
          : code === 'too-large'
            ? r('tooLarge')
            : r('unreadable'),
      );
      setPhase('pick');
    }
  }

  const refresh = (id: string) =>
    client.invalidateQueries({ queryKey: [...storesKey, 'prices', id] });

  async function save() {
    if (!canSave || !built || busy.current) return;
    busy.current = true;
    setSaveError('');
    setPhase('saving');
    const points = built.points.points.map((p, i) => {
      const line = views[built.points.rows[i] ?? -1]?.id;
      const confirmed = line !== undefined && edits[line]?.confirmed === true;
      return {
        key: p.key,
        ...(p.packSize === undefined ? {} : { packSize: p.packSize }),
        ...(p.loose === true ? { loose: true } : {}),
        label: p.label,
        priceCents: p.priceCents,
        confidence: p.confidence,
        ...(confirmed ? { confirm: true } : {}),
      };
    });
    const res = await receipts.record({ storeId, observedOn: date, points }).finally(() => {
      busy.current = false;
    });
    if (!alive.current) return;
    if (res.ok) {
      const store = storeRows?.find((x) => x.id === storeId);
      setSaved({
        pointIds: res.pointIds,
        filledLabels: res.filledLabels,
        n: res.pointIds.length,
        storeId,
        storeName: store?.name ?? '',
      });
      setPhase('saved');
      await refresh(storeId);
      return;
    }
    setPhase('review');
    const err = res.error;
    if (typeof err === 'object' && err.status === 409 && err.code === 'PRICE_JUMP') {
      const row = err.index === undefined ? undefined : built.points.rows[err.index];
      const line = row === undefined ? undefined : views[row]?.id;
      if (line !== undefined) {
        setEdit(line, { serverJump: err.previousCents ?? null, confirmed: false });
        return;
      }
    }
    setSaveError(err === 'network' ? r('offline') : r('saveFailed'));
  }

  async function undo() {
    if (!saved || !online || busy.current) return;
    busy.current = true;
    const res = await receipts
      .undo({ pointIds: saved.pointIds, filledLabels: saved.filledLabels })
      .finally(() => {
        busy.current = false;
      });
    if (!alive.current) return;
    if (res.ok) {
      await refresh(saved.storeId);
      reset(r('undone'));
      statusRef.current?.focus();
    } else {
      setSaveError(r('saveFailed'));
    }
  }

  const total = parsed?.receipt.totalCents;
  const sum = parsed?.receipt.sumCents ?? 0;

  return (
    <>
      <BackLink to="/compras" label={r('back')} />
      <Screen title={r('title')}>
        <div className="mt-4 flex flex-col gap-4">
          {online ? null : (
            <NoticeBox tone="warning" icon={<WifiOff aria-hidden="true" className="size-5" />}>
              {r('offline')}
            </NoticeBox>
          )}
          <div role="status" ref={statusRef} tabIndex={-1} className="outline-none">
            {phase === 'review' && parsed ? (
              <div className="flex flex-col gap-2">
                {total === null || total === undefined ? (
                  <NoticeBox tone="warning">{r('noTotal')}</NoticeBox>
                ) : parsed.receipt.sumMatches ? (
                  <NoticeBox tone="success">{r('sumMatches', { total: money(total) })}</NoticeBox>
                ) : (
                  <NoticeBox tone="warning">
                    {r('sumDiffers', { sum: money(sum), total: money(total) })}
                  </NoticeBox>
                )}
                {parsed.receipt.unparsed > 0 ? (
                  <NoticeBox tone="info">{r('unparsed', { n: parsed.receipt.unparsed })}</NoticeBox>
                ) : null}
              </div>
            ) : phase === 'saved' && saved ? (
              <NoticeBox tone="success" className="flex-wrap items-center">
                <span>
                  {saved.n === 1
                    ? r('savedOne', { store: saved.storeName })
                    : r('savedMany', { n: saved.n, store: saved.storeName })}
                </span>{' '}
                <button
                  type="button"
                  ref={undoRef}
                  className={`${buttonClass} ml-2`}
                  aria-disabled={!online}
                  onClick={() => void undo()}
                >
                  {r('undo')}
                </button>
              </NoticeBox>
            ) : message ? (
              <NoticeBox tone="info">{message}</NoticeBox>
            ) : null}
          </div>
          <Notice tone="danger">{phase === 'pick' ? pickError : saveError}</Notice>

          {phase === 'pick' ? (
            <section className="flex flex-col gap-3" aria-label={r('title')}>
              <p>{r('intro')}</p>
              <div className="flex flex-wrap gap-2">
                <label className={pickClass} aria-disabled={!online}>
                  <FileUp aria-hidden="true" className="size-5" />
                  {pickError ? r('another') : r('pick')}
                  <input
                    type="file"
                    accept="application/pdf,image/*"
                    className="sr-only"
                    disabled={!online}
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      e.target.value = '';
                      if (file) void read(file);
                    }}
                  />
                </label>
                <label className={pickClass} aria-disabled={!online}>
                  <Camera aria-hidden="true" className="size-5" />
                  {r('photo')}
                  <input
                    type="file"
                    accept="image/*"
                    capture="environment"
                    className="sr-only"
                    disabled={!online}
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      e.target.value = '';
                      if (file) void read(file);
                    }}
                  />
                </label>
              </div>
              <p className="text-sm text-ink-muted">{r('limits')}</p>
            </section>
          ) : null}

          {phase === 'reading' ? (
            <section className="flex flex-col gap-2">
              <p id="talao-progress-label">
                {photo ? r('readingPhoto', { pct: Math.round(progress.pct) }) : r('readingPdf')}
              </p>
              <div
                role="progressbar"
                aria-labelledby="talao-progress-label"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(progress.pct)}
                className="h-2 overflow-hidden rounded-full bg-line"
              >
                <div
                  className="h-full bg-primary"
                  style={{ width: `${String(Math.round(progress.pct))}%` }}
                />
              </div>
              {photo ? <p className="text-sm text-ink-muted">{r('firstPhoto')}</p> : null}
            </section>
          ) : null}

          {phase === 'review' || phase === 'saving' ? (
            <section className="flex flex-col gap-4" aria-labelledby="talao-review">
              <h2
                id="talao-review"
                ref={reviewRef}
                tabIndex={-1}
                className="text-xl font-semibold focus:outline-none"
              >
                {r('review')}
              </h2>
              {storeRows?.length === 0 ? (
                <NoticeBox tone="warning">
                  {r('noStores')}{' '}
                  <Link to="/compras/lojas" className="font-semibold underline">
                    {t('screens.shopping.stores.link')}
                  </Link>
                </NoticeBox>
              ) : (
                <SelectField
                  label={r('store')}
                  value={storeId}
                  onChange={(e) => {
                    setStoreChoice(e.target.value);
                    setEdits({});
                  }}
                >
                  <option value="">{r('pickStore')}</option>
                  {(storeRows ?? []).map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.name}
                    </option>
                  ))}
                </SelectField>
              )}
              <TextField
                label={r('date')}
                type="date"
                value={date}
                error={dateError}
                onChange={(e) => {
                  setDateText(e.target.value);
                }}
              />
              {indexFailed ? (
                <Notice tone="danger">{r('prepareFailed')}</Notice>
              ) : !built ? (
                <DelayedLoadingState />
              ) : (
                <>
                  <h3 id="talao-lines" className="font-semibold">
                    {r('lines')}
                  </h3>
                  <ul aria-labelledby="talao-lines" className="flex flex-col gap-3">
                    {views.map((v) => (
                      <ReviewRow
                        key={v.id}
                        view={v}
                        actions={actions}
                        productsApi={products}
                        online={online}
                      />
                    ))}
                  </ul>
                </>
              )}
              {tickedViews.length === 0 && built ? (
                <p className="text-ink-muted">{r('pickOne')}</p>
              ) : null}
              <div className="flex flex-wrap gap-2">
                <Button
                  aria-disabled={!canSave || saving}
                  className="self-start"
                  onClick={() => void save()}
                >
                  {saving ? r('saving') : n === 1 ? r('saveOne') : r('saveMany', { n })}
                </Button>
                <button
                  type="button"
                  className={buttonClass}
                  onClick={() => {
                    reset(r('discarded'));
                  }}
                >
                  {r('discard')}
                </button>
              </div>
            </section>
          ) : null}

          {phase === 'saved' && saved ? (
            <Link to="/compras/lojas/$id" params={{ id: saved.storeId }} className={buttonClass}>
              {r('viewPrices', { store: saved.storeName })}
            </Link>
          ) : null}
        </div>
      </Screen>
    </>
  );
}
