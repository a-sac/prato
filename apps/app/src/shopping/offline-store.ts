/**
 * Offline storage for the shared list (spec 042f, AC8, ADR-007/091): the queue of ops not yet
 * answered and the last server snapshot, kept in IndexedDB behind a tiny `KeyValueStore` seam (no
 * new dependency). One record, tagged with the household id and the session user id: a record of
 * another household or person is never read (it is deleted on the spot), and sign-out or an
 * identity change deletes it too. Reads are strict and fail closed:
 * anything malformed is treated as absent.
 */
import { AISLES, INGREDIENT_UNITS, LIST_BOUNDS } from '@prato/domain';
import type { HouseholdProduct, ListOp, ListProduct } from '@prato/domain';
import { parseRow } from './api.ts';
import { parseShopping } from './list-api.ts';
import type { ShoppingBody } from './list-api.ts';

export interface KeyValueStore {
  get(key: string): Promise<string | undefined>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}

/** In-memory store: unit tests, and the fallback where IndexedDB is missing or blocked. */
export function memoryKeyValueStore(): KeyValueStore {
  const map = new Map<string, string>();
  return {
    get: (key) => Promise.resolve(map.get(key)),
    set: (key, value) => {
      map.set(key, value);
      return Promise.resolve();
    },
    delete: (key) => {
      map.delete(key);
      return Promise.resolve();
    },
  };
}

const DB_NAME = 'prato-offline';
const STORE = 'kv';

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => {
      resolve(req.result);
    };
    req.onerror = () => {
      reject(req.error ?? new Error('idb_failed'));
    };
  });
}

/** IndexedDB-backed store; falls back to memory where IndexedDB is unavailable (jsdom, privacy modes). */
export function idbKeyValueStore(): KeyValueStore {
  if (typeof indexedDB === 'undefined') return memoryKeyValueStore();
  let opened: Promise<IDBDatabase> | undefined;
  const db = () => {
    opened ??= new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open(DB_NAME, 1);
      open.onupgradeneeded = () => {
        open.result.createObjectStore(STORE);
      };
      open.onsuccess = () => {
        resolve(open.result);
      };
      open.onerror = () => {
        reject(open.error ?? new Error('idb_open_failed'));
      };
    });
    return opened;
  };
  const store = async (mode: IDBTransactionMode) =>
    (await db()).transaction(STORE, mode).objectStore(STORE);
  return {
    async get(key) {
      const v = await request<unknown>((await store('readonly')).get(key));
      return typeof v === 'string' ? v : undefined;
    },
    async set(key, value) {
      await request((await store('readwrite')).put(value, key));
    },
    async delete(key) {
      await request((await store('readwrite')).delete(key));
    },
  };
}

export interface OfflineQueue {
  ops: ListOp[];
  /** Products named by queued adds, so the overlay can show them before the server answers. */
  products: Record<string, ListProduct>;
}

const KEY = 'shopping.v1';

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function parseOp(v: unknown): ListOp | null {
  if (!isRecord(v) || typeof v.id !== 'string' || typeof v.at !== 'number') return null;
  if (!Number.isFinite(v.at)) return null;
  if (v.op === 'add') {
    return typeof v.key === 'string' && /^(food|name):./.test(v.key)
      ? { op: 'add', id: v.id, key: v.key, at: v.at }
      : null;
  }
  if (
    (v.op === 'check' || v.op === 'atHome' || v.op === 'remove') &&
    typeof v.value === 'boolean'
  ) {
    return { op: v.op, id: v.id, value: v.value, at: v.at };
  }
  return null;
}

const PRODUCT_NAME_MAX = 120;

function parseProducts(v: unknown): Record<string, ListProduct> {
  const out: Record<string, ListProduct> = {};
  if (!isRecord(v)) return out;
  for (const [key, p] of Object.entries(v)) {
    if (!isRecord(p) || typeof p.name !== 'string') continue;
    const name = p.name.trim();
    if (name.length === 0 || name.length > PRODUCT_NAME_MAX) continue;
    const aisle = AISLES.find((a) => a === p.aisle);
    const unit = INGREDIENT_UNITS.find((u) => u === p.unit);
    if (!aisle || !unit) continue;
    out[key] = { name, aisle, unit };
  }
  return out;
}

function parseRows(v: unknown): HouseholdProduct[] | null {
  if (!Array.isArray(v)) return null;
  try {
    return (v as unknown[]).map(parseRow);
  } catch {
    return null;
  }
}

interface Stored {
  householdId: string;
  userId: string;
  ops: ListOp[];
  products: Record<string, ListProduct>;
  snapshot: ShoppingBody | null;
  /** The household's product rows, for adding known products offline. */
  productRows: HouseholdProduct[] | null;
}

export class OfflineStore {
  // Every read-modify-write runs in order, so a wipe can never be overtaken by an older write.
  private chain: Promise<unknown> = Promise.resolve();

  constructor(private readonly kv: KeyValueStore) {}

  private run<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.chain.then(fn, fn);
    this.chain = next.catch(() => undefined);
    return next;
  }

  private async read(householdId: string, userId: string): Promise<Stored> {
    const empty: Stored = {
      householdId,
      userId,
      ops: [],
      products: {},
      snapshot: null,
      productRows: null,
    };
    let raw: string | undefined;
    try {
      raw = await this.kv.get(KEY);
    } catch {
      return empty;
    }
    if (raw === undefined) return empty;
    try {
      const v: unknown = JSON.parse(raw);
      if (!isRecord(v)) return empty;
      if (v.householdId !== householdId || v.userId !== userId) {
        // Another person's (or household's) record: fail closed and remove it.
        try {
          await this.kv.delete(KEY);
        } catch {
          // The tag still keeps it from being read.
        }
        return empty;
      }
      const ops = (Array.isArray(v.ops) ? (v.ops as unknown[]) : [])
        .map(parseOp)
        .filter((o): o is ListOp => o !== null);
      let snapshot: ShoppingBody | null = null;
      try {
        snapshot = v.snapshot == null ? null : parseShopping(v.snapshot);
      } catch {
        snapshot = null;
      }
      return {
        householdId,
        userId,
        ops,
        products: parseProducts(v.products),
        snapshot,
        productRows: parseRows(v.productRows),
      };
    } catch {
      return empty;
    }
  }

  private async write(s: Stored): Promise<void> {
    try {
      await this.kv.set(KEY, JSON.stringify(s));
    } catch {
      // Storage full or blocked: the in-memory queue still works; nothing to surface.
    }
  }

  loadQueue(householdId: string, userId: string): Promise<OfflineQueue> {
    return this.run(async () => {
      const s = await this.read(householdId, userId);
      return { ops: s.ops, products: s.products };
    });
  }

  saveQueue(householdId: string, userId: string, queue: OfflineQueue): Promise<void> {
    return this.run(async () => {
      const s = await this.read(householdId, userId);
      const ops = queue.ops.slice(-LIST_BOUNDS.opsMax * 20);
      await this.write({ ...s, ops, products: queue.products });
    });
  }

  loadSnapshot(householdId: string, userId: string): Promise<ShoppingBody | null> {
    return this.run(async () => (await this.read(householdId, userId)).snapshot);
  }

  saveSnapshot(householdId: string, userId: string, snapshot: ShoppingBody): Promise<void> {
    return this.run(async () => {
      const s = await this.read(householdId, userId);
      await this.write({ ...s, snapshot });
    });
  }

  loadProducts(householdId: string, userId: string): Promise<HouseholdProduct[] | null> {
    return this.run(async () => (await this.read(householdId, userId)).productRows);
  }

  saveProducts(
    householdId: string,
    userId: string,
    productRows: readonly HouseholdProduct[],
  ): Promise<void> {
    return this.run(async () => {
      const s = await this.read(householdId, userId);
      await this.write({ ...s, productRows: [...productRows] });
    });
  }

  /**
   * Wipe that never holds the caller up: IndexedDB can hang (a known iOS Safari bug), and sign-out
   * must finish. The wipe stays queued and runs when storage answers.
   */
  wipeWithin(ms: number): Promise<void> {
    return Promise.race([
      this.wipe().catch(() => undefined),
      new Promise<void>((resolve) => setTimeout(resolve, ms)),
    ]);
  }

  /** Sign-out or identity change: nothing of this person's list stays on the phone. */
  wipe(): Promise<void> {
    return this.run(async () => {
      try {
        await this.kv.delete(KEY);
      } catch {
        // Nothing more can be done; the household tag still keeps it from another household.
      }
    });
  }
}
