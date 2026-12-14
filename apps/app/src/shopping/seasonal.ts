/**
 * Spec 047b: the Compras "Sugestão da época" card. Client-only: the calendar lives in the lazy
 * product-index chunk, the suggestion is pure (same for every member and device), and only the
 * dismissal is device-local.
 */
import { seasonalSuggestion } from '@prato/domain';
import type {
  HouseholdProduct,
  IsoDate,
  Product,
  SeasonalCalendar,
  SeasonalSuggestion,
} from '@prato/domain';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useProductIndex } from './use-product-index';

export const SEASONAL_DISMISS_KEY = 'prato.seasonal.dismissed';
const KEEP_WEEKS = 8;

export interface SeasonalDismissStore {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => readonly string[];
  dismiss: (week: IsoDate) => void;
}

/** `getStorage` is a getter because merely reading `window.localStorage` can throw. */
export function createSeasonalDismissStore(
  getStorage: () => Pick<Storage, 'getItem' | 'setItem'>,
): SeasonalDismissStore {
  const parse = (raw: string | null): string[] => {
    try {
      const v: unknown = raw ? JSON.parse(raw) : [];
      return Array.isArray(v)
        ? v.filter((w): w is string => typeof w === 'string').slice(-KEEP_WEEKS)
        : [];
    } catch {
      return [];
    }
  };
  // The raw string keys the cache, so the snapshot is stable and a change made elsewhere is seen.
  let lastRaw: string | null | undefined;
  let weeks: readonly string[] = [];
  const listeners = new Set<() => void>();
  const refresh = () => {
    try {
      const raw = getStorage().getItem(SEASONAL_DISMISS_KEY);
      if (raw !== lastRaw) {
        lastRaw = raw;
        weeks = parse(raw);
      }
    } catch {
      // Unreadable storage: keep what this session holds.
    }
  };
  return {
    subscribe(l) {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
    getSnapshot() {
      refresh();
      return weeks;
    },
    dismiss(week) {
      refresh();
      if (weeks.includes(week)) return;
      weeks = [...weeks, week].slice(-KEEP_WEEKS);
      try {
        const raw = JSON.stringify(weeks);
        getStorage().setItem(SEASONAL_DISMISS_KEY, raw);
        lastRaw = raw;
      } catch {
        // The dismissal still holds for this session.
      }
      for (const l of listeners) l();
    },
  };
}

let defaultStore: SeasonalDismissStore | null = null;
function browserStore(): SeasonalDismissStore {
  defaultStore ??= createSeasonalDismissStore(() => window.localStorage);
  return defaultStore;
}

/** Whether `week` was dismissed on this device, and how to dismiss it. */
export function useSeasonalDismissed(
  week: IsoDate | null,
  store: SeasonalDismissStore = browserStore(),
) {
  const weeks = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  return {
    dismissed: week !== null && weeks.includes(week),
    dismiss: (w: IsoDate) => {
      store.dismiss(w);
    },
  };
}

/** The pick plus the product to add; `null` while the lazy chunk loads or when nothing fits. */
export function useSeasonalSuggestion(input: {
  enabled: boolean;
  week: IsoDate | null;
  rows: readonly HouseholdProduct[] | undefined;
  onList: readonly string[];
}): { suggestion: SeasonalSuggestion; product: Product } | null {
  const { enabled, week, rows, onList } = input;
  const index = useProductIndex(rows);
  const [cal, setCal] = useState<SeasonalCalendar | undefined>();
  useEffect(() => {
    if (!enabled || cal) return;
    let live = true;
    void import('./product-index').then(
      (m) => {
        if (live) setCal(m.seasonalCalendar);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [enabled, cal]);
  return useMemo(() => {
    if (!enabled || !week || !cal || !index) return null;
    const suggestion = seasonalSuggestion({
      cal,
      week,
      onList: new Set(onList),
      usage: index.usage,
    });
    const product = suggestion ? index.products.get(suggestion.key) : undefined;
    return suggestion && product ? { suggestion, product } : null;
  }, [enabled, week, cal, index, onList]);
}
