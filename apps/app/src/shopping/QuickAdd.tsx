/**
 * Quick add to the household list (spec 041d): a suggestion field over the product index plus
 * one-tap "Compras habituais" chips. Picking a known product calls `onAdd` with no request; a new
 * name is POSTed first and `onAdd` gets the product the server returns (the server is the
 * authority). Until the lazy index is in, the typed text goes straight to the server.
 */
import {
  frequentProducts,
  localIsoDate,
  nameKey,
  resolveProduct,
  suggestProducts,
} from '@prato/domain';
import type { Aisle, Product } from '@prato/domain';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { lazy, Suspense, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { ComboboxOption } from '@/components/food-combobox';
import { nativeNeutralButtonClass } from '@/components/button-classes';
import { Button } from '@/components/form';
import { Notice } from '@/components/notice';
import { t, type MessageKey } from '@/i18n';
import { useNowMs } from '@/lib/use-now';
import { useOnline } from '@/lib/use-online';
import { createProductsApi, type ProductsApi } from './api.ts';
import { productListQuery, productsKey } from './query.ts';
import type { KeptProducts } from './query.ts';
import { useProductIndex } from './use-product-index.ts';

// React Aria stays out of the entry chunk (ADR-057/063); a plain field is shown until it loads.
const FoodCombobox = lazy(() =>
  import('@/components/food-combobox').then((m) => ({ default: m.FoodCombobox })),
);

const NEW_ID = '\u0000new';
const NAME_MAX = 60;
const defaultApi = createProductsApi();

const q = (key: string, vars?: Record<string, string | number>) =>
  t(`screens.shopping.quickAdd.${key}` as MessageKey, vars);
export const aisleLabel = (a: Aisle): string => t(`screens.shopping.aisles.${a}` as MessageKey);

const fieldClass =
  'min-h-11 w-full rounded-input border border-field-border bg-surface px-3 text-ink';

export function QuickAdd({
  label,
  exclude,
  onAdd,
  api = defaultApi,
  kept,
  headingLevel = 3,
}: {
  label: string;
  /** Item keys that are not offered (already on the list). */
  exclude: readonly string[];
  onAdd: (product: Product) => void;
  api?: ProductsApi;
  /** Product rows kept on the phone, so known products can be added after an offline reload. */
  kept?: KeptProducts | undefined;
  /** Level of the "frequent" heading, so it follows the host screen's outline. */
  headingLevel?: 2 | 3;
}) {
  const id = useId();
  const Heading = headingLevel === 2 ? 'h2' : 'h3';
  const online = useOnline();
  const client = useQueryClient();
  const rows = useQuery(productListQuery(api, kept));
  const index = useProductIndex(rows.data);
  const today = localIsoDate(useNowMs(), 'Europe/Lisbon');
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // The plain field is swapped for the combobox when the index loads: hand the focus over.
  const box = useRef<HTMLDivElement>(null);
  const plainFocused = useRef(false);
  const inFlight = useRef(false);
  useEffect(() => {
    if (!plainFocused.current) return;
    const combo = box.current?.querySelector<HTMLInputElement>('input[role="combobox"]');
    if (combo) {
      plainFocused.current = false;
      combo.focus();
    }
  });

  const resolved = useMemo(
    () => (index && text.trim() ? resolveProduct(index, text) : undefined),
    [index, text],
  );

  const options = useMemo((): ComboboxOption[] => {
    if (!index) return [];
    const found = suggestProducts(index, text, today, { exclude }).map((p) => ({
      id: p.key,
      name: p.name,
      detail: index.recurring.has(p.key)
        ? q('recurringDetail', { aisle: aisleLabel(p.aisle) })
        : aisleLabel(p.aisle),
    }));
    if (resolved && 'new' in resolved) {
      found.push({
        id: NEW_ID,
        name: q('addNamed', { name: resolved.new.name }),
        detail: q('newProduct', { aisle: aisleLabel(resolved.new.aisle) }),
      });
    }
    return found;
  }, [index, text, today, exclude, resolved]);

  const chips = useMemo(
    () => (index ? frequentProducts(index, today, { exclude }) : []),
    [index, today, exclude],
  );

  const added = (p: Product) => {
    setText('');
    setError('');
    onAdd(p);
  };

  async function create(name: string) {
    if (inFlight.current) return;
    if (name.length > NAME_MAX) {
      setError(q('tooLong'));
      return;
    }
    if (resolved && 'invalid' in resolved) {
      setError(q('invalidName'));
      return;
    }
    if (!online) {
      setError(q('needsConnection'));
      return;
    }
    inFlight.current = true;
    setBusy(true);
    setError('');
    const res = await api.create(name).finally(() => {
      inFlight.current = false;
    });
    setBusy(false);
    if (res.ok) {
      void client.invalidateQueries({ queryKey: productsKey });
      added(res.product);
    } else if (res.error === 'network') setError(q('needsConnection'));
    else setError(res.error.status === 400 ? q('invalidName') : q('failed'));
  }

  function submit() {
    const name = text.trim();
    if (!name || busy) return;
    // Without the index the typed name can still be an excluded `name:` key.
    const key = resolved && 'existing' in resolved ? resolved.existing.key : nameKey(name);
    if (exclude.includes(key)) {
      setText('');
      setError(q('alreadyThere'));
    } else if (resolved && 'existing' in resolved) added(resolved.existing);
    else void create(name);
  }

  function pick(key: string) {
    if (key === NEW_ID) {
      if (resolved && 'new' in resolved) void create(resolved.new.name);
      return;
    }
    const p = index?.products.get(key);
    if (p) added(p);
  }

  const plain = (
    <label className="flex flex-col gap-1.5">
      <span className="font-semibold">{label}</span>
      <input
        id={`${id}-plain`}
        autoComplete="off"
        className={fieldClass}
        value={text}
        onFocus={() => {
          plainFocused.current = true;
        }}
        onBlur={() => {
          plainFocused.current = false;
        }}
        onChange={(e) => {
          setText(e.target.value);
        }}
      />
    </label>
  );

  return (
    <div className="flex flex-col gap-3">
      <form
        className="flex flex-col gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div ref={box}>
          {index ? (
            <Suspense fallback={plain}>
              <FoodCombobox
                label={label}
                value={text}
                onChange={setText}
                options={options}
                listLabel={q('suggestions')}
                onPick={pick}
                onEnter={submit}
              />
            </Suspense>
          ) : (
            plain
          )}
        </div>
        <Button type="submit" aria-disabled={busy || !text.trim()} className="self-start">
          {q('add')}
        </Button>
        <Notice tone="danger">{error}</Notice>
      </form>
      {chips.length > 0 ? (
        <section aria-labelledby={`${id}-freq`} className="flex flex-col gap-2">
          <Heading id={`${id}-freq`} className="text-sm font-semibold text-ink-muted">
            {q('frequent')}
          </Heading>
          <ul className="flex flex-wrap gap-2">
            {chips.map((p) => (
              <li key={p.key}>
                <button
                  type="button"
                  aria-label={q('addChip', { name: p.name })}
                  onClick={() => {
                    added(p);
                  }}
                  className={`min-h-11 rounded-full px-4 ${nativeNeutralButtonClass}`}
                >
                  {p.name}
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
