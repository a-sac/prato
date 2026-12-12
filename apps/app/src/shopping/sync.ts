/**
 * Serialised op queue for the shared list (spec 042d, ADR-007/091; the 029c pattern). Ops are
 * applied at once to the view through the domain's `applyListOps` (the same code as the server),
 * then sent in order, one request in flight. The server snapshot replaces the cache on every
 * answer; ops not yet answered stay laid over it. In memory only: the offline store is 042f.
 */
import { applyListOps, LIST_BOUNDS } from '@prato/domain';
import type { ListItem, ListOp, ListProduct, Product } from '@prato/domain';
import type { QueryClient } from '@tanstack/react-query';
import { useEffect, useState, useSyncExternalStore } from 'react';
import type { ListItemBody, ShoppingApi, ShoppingBody } from './list-api.ts';
import { shoppingKey } from './list-query.ts';

export interface ListSyncState {
  readonly pending: readonly ListOp[];
  readonly inFlight: boolean;
  /** The last request failed and will be retried. */
  readonly failed: boolean;
  /** The server turned down some ops of the last answered batch. */
  readonly ignored: boolean;
}

const RETRY_MS = 3_000;

export class ListSync {
  private state: ListSyncState = { pending: [], inFlight: false, failed: false, ignored: false };
  private readonly listeners = new Set<() => void>();
  private readonly products = new Map<string, ListProduct>();
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly api: ShoppingApi,
    private readonly client: QueryClient,
  ) {}

  readonly subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };

  readonly getState = (): ListSyncState => this.state;

  /** True while a write is in flight or waiting: the poll holds off. */
  readonly busy = (): boolean => this.state.inFlight || this.state.pending.length > 0;

  readonly product = (key: string): ListProduct | undefined => this.products.get(key);

  /** Lays ops over the view and starts sending them. `known` are the products the adds name. */
  enqueue(ops: readonly ListOp[], known: readonly Product[] = []): void {
    for (const p of known) this.products.set(p.key, { name: p.name, aisle: p.aisle, unit: p.unit });
    this.set({ pending: [...this.state.pending, ...ops], ignored: false });
    void this.flush();
  }

  /** Epoch ms for op times and the overlay; one seam for the clock. */
  readonly now = (): number => Date.now();

  setChecked(id: string, value: boolean): void {
    this.enqueue([{ op: 'check', id, value, at: this.now() }]);
  }

  setAtHome(id: string, value: boolean): void {
    this.enqueue([{ op: 'atHome', id, value, at: this.now() }]);
  }

  /** A client-minted id makes the add idempotent on replay (ADR-080). */
  addProduct(product: Product): void {
    this.enqueue(
      [{ op: 'add', id: crypto.randomUUID(), key: product.key, at: this.now() }],
      [product],
    );
  }

  dismissIgnored(): void {
    this.set({ ignored: false });
  }

  dispose(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  private set(patch: Partial<ListSyncState>): void {
    this.state = { ...this.state, ...patch };
    for (const fn of this.listeners) fn();
  }

  private async flush(): Promise<void> {
    if (this.state.inFlight || this.state.pending.length === 0) return;
    clearTimeout(this.timer);
    this.timer = undefined;
    const batch = this.state.pending.slice(0, LIST_BOUNDS.opsMax);
    this.set({ inFlight: true });
    const res = await this.api.ops(batch);
    if (res.ok) {
      this.client.setQueryData(shoppingKey, res.body);
      this.set({
        inFlight: false,
        failed: false,
        pending: this.state.pending.slice(batch.length),
        ignored: res.ignored > 0 || this.state.ignored,
      });
      void this.flush();
      return;
    }
    const e = res.error;
    const transient = e === 'network' || e.status >= 500 || e.status === 429;
    if (transient) {
      this.set({ inFlight: false, failed: true });
      this.timer = setTimeout(() => void this.flush(), RETRY_MS);
    } else {
      // A request the server will never accept: drop it and show the list as it really is.
      this.set({ inFlight: false, failed: true, pending: this.state.pending.slice(batch.length) });
      void this.client.invalidateQueries({ queryKey: shoppingKey });
      void this.flush();
    }
  }
}

export function useListSync(api: ShoppingApi, client: QueryClient): ListSync {
  const [sync] = useState(() => new ListSync(api, client));
  useEffect(
    () => () => {
      sync.dispose();
    },
    [sync],
  );
  return sync;
}

export function useListSyncState(sync: ListSync): ListSyncState {
  return useSyncExternalStore(sync.subscribe, sync.getState);
}

function toListItem(i: ListItemBody): ListItem {
  // Times are 1 (not 0) on a set flag so any pending op, which is newer, wins the overlay.
  return {
    ...i,
    qty: i.qty,
    packs: i.packs,
    checkedAt: i.checked ? 1 : 0,
    atHomeAt: i.atHome ? 1 : 0,
    removed: false,
    removedAt: 0,
  };
}

/** The server snapshot with the pending ops laid over it, manual duplicates of a key folded. */
export function overlayItems(
  body: ShoppingBody,
  pending: readonly ListOp[],
  product: (key: string) => ListProduct | undefined,
  now: number,
): ListItem[] {
  const base = body.items.map(toListItem);
  const items =
    pending.length === 0 ? base : [...applyListOps(base, pending, { now, product }).items];
  const seen = new Set<string>();
  return items
    .filter((i) => {
      if (i.start !== null || i.removed || i.checked || i.atHome) return true;
      if (seen.has(i.key)) return false;
      seen.add(i.key);
      return true;
    })
    .map((i) => (i.checked && i.checkedAt <= 1 ? { ...i, checkedAt: now } : i));
}
