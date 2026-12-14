/**
 * Serialised op queue for the shared list (spec 042d, ADR-007/091; the 029c pattern). Ops are
 * applied at once to the view through the domain's `applyListOps` (the same code as the server),
 * then sent in order, one request in flight. The server snapshot replaces the cache on every
 * answer; ops not yet answered stay laid over it. With an `OfflineStore` (042f) the queue also
 * survives a reload and is sent when the phone is online again.
 */
import { applyListOps, LIST_BOUNDS } from '@prato/domain';
import type { HouseholdProduct, ListItem, ListOp, ListProduct, Product } from '@prato/domain';
import { onlineManager } from '@tanstack/react-query';
import type { QueryClient } from '@tanstack/react-query';
import { useEffect, useState, useSyncExternalStore } from 'react';
import type { ListItemBody, ShoppingApi, ShoppingBody } from './list-api.ts';
import { shoppingKey } from './list-query.ts';
import type { OfflineQueue, OfflineStore } from './offline-store.ts';

export interface ListSyncState {
  readonly pending: readonly ListOp[];
  readonly inFlight: boolean;
  /** The last request failed and will be retried. */
  readonly failed: boolean;
  /** The server turned down some ops of the last answered batch. */
  readonly ignored: boolean;
}

const RETRY_MS = 3_000;
const IDB_TIMEOUT_MS = 2_500;

export class ListSync {
  private state: ListSyncState = { pending: [], inFlight: false, failed: false, ignored: false };
  private readonly listeners = new Set<() => void>();
  private readonly products = new Map<string, ListProduct>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private disposed = false;
  /** Ids of ops the server already answered, so a late-loaded stored queue never resends them. */
  private readonly sentIds = new Set<string>();

  constructor(
    private readonly api: ShoppingApi,
    private readonly client: QueryClient,
    private readonly offline: OfflineStore | null = null,
  ) {}

  private householdId: string | null = null;
  private userId: string | null = null;
  private hydrating: Promise<void> | null = null;

  /**
   * Starts persisting the queue for this household (spec 042f): ops a previous visit left behind
   * are loaded in front of the ones queued since, then sent. Safe to call more than once.
   */
  hydrate(householdId: string, userId: string): Promise<void> {
    if (this.disposed || !this.offline) return Promise.resolve();
    if (this.householdId === householdId && this.userId === userId && this.hydrating) {
      return this.hydrating;
    }
    this.householdId = householdId;
    this.userId = userId;
    this.hydrated = false;
    const offline = this.offline;
    // IndexedDB can hang (Safari private mode, a blocked upgrade): never wait on it for long, or
    // no write would ever be sent. Past the timeout the queue runs from memory; stored ops that
    // turn up late are merged in front, minus the ones already sent (ops are idempotent by id).
    const load = offline.loadQueue(householdId, userId);
    const timedOut = Symbol('timeout');
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<typeof timedOut>((resolve) => {
      timer = setTimeout(() => {
        resolve(timedOut);
      }, IDB_TIMEOUT_MS);
    });
    const apply = (stored: OfflineQueue | null): void => {
      if (this.isDisposed() || this.householdId !== householdId || this.userId !== userId) {
        return;
      }
      if (stored) {
        for (const [key, p] of Object.entries(stored.products)) {
          if (!this.products.has(key)) this.products.set(key, p);
        }
      }
      const known = new Set([...this.state.pending.map((o) => o.id), ...this.sentIds]);
      const ops = (stored?.ops ?? []).filter((o) => !known.has(o.id));
      if (ops.length > 0) this.set({ pending: [...ops, ...this.state.pending] });
      else if (!this.hydrated) this.persist();
      this.hydrated = true;
      void this.flush();
    };
    const stored = load.catch(() => null);
    this.hydrating = Promise.race([stored, timeout]).then((r) => {
      clearTimeout(timer);
      if (r === timedOut) {
        if (!this.isDisposed() && this.householdId === householdId && this.userId === userId) {
          this.hydrated = true;
          void this.flush();
        }
        void stored.then(apply);
      } else {
        apply(r);
      }
    });
    return this.hydrating;
  }

  /** Keeps the last server answer for a cold offline load (DR-37). */
  saveSnapshot(body: ShoppingBody): void {
    if (this.disposed || !this.offline || this.householdId === null || this.userId === null) return;
    void this.offline.saveSnapshot(this.householdId, this.userId, body);
  }

  /** Keeps the household's product rows; nothing is written once this queue has ended (sign-out). */
  saveProducts(householdId: string, userId: string, rows: readonly HouseholdProduct[]): void {
    if (this.disposed || !this.offline) return;
    void this.offline.saveProducts(householdId, userId, rows);
  }

  /** The last stored answer for this household, if any. */
  loadSnapshot(householdId: string, userId: string): Promise<ShoppingBody | null> {
    if (!this.offline) return Promise.resolve(null);
    // A hung store must not hold the list's first load: show the network answer instead.
    return Promise.race([
      this.offline.loadSnapshot(householdId, userId).catch(() => null),
      new Promise<null>((resolve) =>
        setTimeout(() => {
          resolve(null);
        }, IDB_TIMEOUT_MS),
      ),
    ]);
  }

  private persist(): void {
    // Not before hydration finished: an empty queue must not overwrite what is waiting on disk.
    if (
      this.disposed ||
      !this.offline ||
      this.householdId === null ||
      this.userId === null ||
      !this.hydrated
    ) {
      return;
    }
    const products: Record<string, ListProduct> = {};
    for (const op of this.state.pending) {
      if (op.op !== 'add') continue;
      const p = this.products.get(op.key);
      if (p) products[op.key] = p;
    }
    void this.offline.saveQueue(this.householdId, this.userId, {
      ops: [...this.state.pending],
      products,
    });
  }

  private hydrated = false;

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
    if (this.disposed) return;
    // A poll already in flight must not land over this write with a stale snapshot.
    void this.client.cancelQueries({ queryKey: shoppingKey });
    for (const p of known) this.products.set(p.key, { name: p.name, aisle: p.aisle, unit: p.unit });
    this.set({ pending: [...this.state.pending, ...ops], ignored: false, failed: false });
    void this.flush();
  }

  /** Epoch ms for op times and the overlay; one seam for the clock. */
  readonly now = (): number => Date.now();

  private lastAt = 0;

  /** Strictly increasing op times, so an undo always beats the write it reverses (field LWW). */
  readonly stamp = (): number => {
    this.lastAt = Math.max(this.now(), this.lastAt + 1);
    return this.lastAt;
  };

  /** One request for a set of rows: the same register on every id (select actions and undo). */
  setMany(op: 'check' | 'atHome' | 'remove', ids: readonly string[], value: boolean): void {
    if (ids.length === 0) return;
    const at = this.stamp();
    this.enqueue(ids.map((id) => ({ op, id, value, at })));
  }

  setChecked(id: string, value: boolean): void {
    this.setMany('check', [id], value);
  }

  setAtHome(id: string, value: boolean): void {
    this.setMany('atHome', [id], value);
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

  /** Ends this queue for good (identity change): nothing more is sent, cached or retried. */
  dispose(): void {
    this.disposed = true;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.products.clear();
    this.state = { ...this.state, pending: [], inFlight: false, failed: false };
    for (const fn of this.listeners) fn();
  }

  /** A method, so a check after an await is not narrowed away by the earlier one. */
  private isDisposed(): boolean {
    return this.disposed;
  }

  /** A screen mounted again: send what a failed request left waiting. */
  resume(): void {
    void this.flush();
  }

  private set(patch: Partial<ListSyncState>): void {
    const before = this.state.pending;
    this.state = { ...this.state, ...patch };
    if (this.state.pending !== before) this.persist();
    for (const fn of this.listeners) fn();
  }

  private async flush(): Promise<void> {
    if (this.disposed || this.state.inFlight || this.state.pending.length === 0) return;
    // Stored ops go first: wait for them (hydrate flushes when it is done).
    if (this.householdId !== null && !this.hydrated) return;
    clearTimeout(this.timer);
    this.timer = undefined;
    const batch = this.state.pending.slice(0, LIST_BOUNDS.opsMax);
    // Removed by identity, so ops added to the queue meanwhile can never shift what is dropped.
    const sent = new Set<ListOp>(batch);
    const rest = () => this.state.pending.filter((o) => !sent.has(o));
    this.set({ inFlight: true });
    const res = await this.api.ops(batch);
    if (this.isDisposed()) return;
    if (res.ok) {
      for (const o of batch) this.sentIds.add(o.id);
      this.client.setQueryData(shoppingKey, res.body);
      this.set({
        inFlight: false,
        failed: false,
        pending: rest(),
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
      for (const o of batch) this.sentIds.add(o.id);
      this.set({ inFlight: false, failed: true, pending: rest() });
      // The notice stays only until the real list is back; a later write clears it too.
      void this.client.invalidateQueries({ queryKey: shoppingKey }).then(() => {
        if (!this.disposed && this.timer === undefined) this.set({ failed: false });
      });
      void this.flush();
    }
  }
}

// One queue per query client, alive across screen changes so a failed write is still retried
// after the shopper leaves Compras. It ends only with the identity (`endListSync`).
const syncs = new WeakMap<QueryClient, ListSync>();

/** Ends the queue of the previous identity: its ops are dropped, never sent under another session. */
export function endListSync(client: QueryClient): void {
  syncs.get(client)?.dispose();
  syncs.delete(client);
}

export function useListSync(
  api: ShoppingApi,
  client: QueryClient,
  offline: OfflineStore | null = null,
): ListSync {
  const [sync] = useState(() => {
    let s = syncs.get(client);
    if (!s) {
      s = new ListSync(api, client, offline);
      syncs.set(client, s);
    }
    return s;
  });
  useEffect(() => {
    sync.resume();
    // Back online: send what waited (the 3 s retry may be a while off).
    return onlineManager.subscribe((online) => {
      if (online) sync.resume();
    });
  }, [sync]);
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
