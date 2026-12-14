import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { LIST_BOUNDS } from '@prato/domain';
import { fakeShopping, itemBody, shoppingBody } from '@/test/fake-shopping';
import type { ShoppingApi } from './list-api';
import { shoppingKey } from './list-query';
import { OfflineStore, memoryKeyValueStore } from './offline-store';
import type { KeyValueStore } from './offline-store';
import { ListSync, overlayItems } from './sync';

const NOW = Date.UTC(2025, 11, 10, 12);

describe('overlayItems', () => {
  const body = shoppingBody({
    items: [
      itemBody('a'),
      itemBody('c', { checked: true }),
      itemBody('m', { start: null, key: 'name:detergente', origins: ['manual'], qty: null }),
      itemBody('m2', { start: null, key: 'name:detergente', origins: ['manual'], qty: null }),
    ],
  });

  it('lays pending ops over the snapshot and folds duplicate open manual keys', () => {
    const items = overlayItems(
      body,
      [
        { op: 'check', id: 'a', value: true, at: NOW - 1000 },
        { op: 'check', id: 'c', value: false, at: NOW - 1000 },
      ],
      () => undefined,
      NOW,
    );
    expect(items.find((i) => i.id === 'a')?.checked).toBe(true);
    expect(items.find((i) => i.id === 'c')?.checked).toBe(false);
    expect(items.filter((i) => i.key === 'name:detergente')).toHaveLength(1);
  });

  it('keeps checked manual items of the snapshot out of the expired set', () => {
    const items = overlayItems(
      shoppingBody({
        items: [itemBody('m', { start: null, origins: ['manual'], qty: null, checked: true })],
      }),
      [],
      () => undefined,
      NOW,
    );
    expect(items[0]?.checkedAt).toBe(NOW);
  });
});

describe('ListSync', () => {
  const setup = (api: ShoppingApi) => {
    const client = new QueryClient();
    return { client, sync: new ListSync(api, client) };
  };
  const flushAll = () => new Promise((r) => setTimeout(r, 0));

  it('sends ops in order, one request at a time, and caches the server body', async () => {
    const fake = fakeShopping(shoppingBody({ items: [itemBody('a'), itemBody('b')] }));
    const { sync, client } = setup(fake);
    sync.enqueue([{ op: 'check', id: 'a', value: true, at: Date.now() }]);
    sync.enqueue([{ op: 'check', id: 'b', value: true, at: Date.now() }]);
    expect(sync.busy()).toBe(true);
    await flushAll();
    await flushAll();
    expect(sync.getState().pending).toHaveLength(0);
    expect(sync.busy()).toBe(false);
    expect(fake.ops.mock.calls.flatMap((c) => c[0]).map((o) => o.id)).toEqual(['a', 'b']);
    expect(client.getQueryData(shoppingKey)).toBeDefined();
  });

  it('stamp is strictly increasing even when the clock is frozen or goes back', () => {
    const ops = vi.fn<ShoppingApi['ops']>(() =>
      Promise.resolve({ ok: true, body: shoppingBody(), ignored: 0 }),
    );
    const { sync } = setup({ get: vi.fn(), ops, generate: vi.fn() });
    const clock = vi.spyOn(sync, 'now');
    clock.mockReturnValue(5_000);
    const a = sync.stamp();
    const b = sync.stamp();
    clock.mockReturnValue(1_000);
    const c = sync.stamp();
    expect(a).toBe(5_000);
    expect(b).toBeGreaterThan(a);
    expect(c).toBeGreaterThan(b);
  });

  it('setMany stamps every call after the last, sends nothing for no ids, and setChecked/setAtHome use it', async () => {
    const ops = vi.fn<ShoppingApi['ops']>(() =>
      Promise.resolve({ ok: true, body: shoppingBody(), ignored: 0 }),
    );
    const { sync } = setup({ get: vi.fn(), ops, generate: vi.fn() });
    vi.spyOn(sync, 'now').mockReturnValue(7_000);
    sync.setMany('atHome', [], true);
    expect(sync.getState().pending).toHaveLength(0);
    expect(ops).not.toHaveBeenCalled();
    sync.setMany('remove', ['a', 'b'], true);
    sync.setMany('remove', ['a', 'b'], false);
    sync.setChecked('a', true);
    sync.setAtHome('a', true);
    await flushAll();
    const sent = ops.mock.calls.flatMap((c) => c[0]);
    const times = sent.map((o) => ('at' in o ? o.at : 0));
    expect(sent).toHaveLength(6);
    expect(times[0]).toBe(times[1]);
    expect(times[2]).toBe(times[3]);
    // One stamp per call: strictly increasing across calls even on a frozen clock.
    const perCall = [times[0], times[2], times[4], times[5]] as number[];
    expect(perCall.every((t, i) => i === 0 || t > (perCall[i - 1] ?? 0))).toBe(true);
  });

  it('a selection over the batch bound is chunked in order, so the undo still lands after the action', async () => {
    const ops = vi.fn<ShoppingApi['ops']>(() =>
      Promise.resolve({ ok: true, body: shoppingBody(), ignored: 0 }),
    );
    const { sync } = setup({ get: vi.fn(), ops, generate: vi.fn() });
    vi.spyOn(sync, 'now').mockReturnValue(9_000);
    const ids = Array.from({ length: LIST_BOUNDS.opsMax + 1 }, (_, i) => `i${String(i)}`);
    sync.setMany('remove', ids, true);
    sync.setMany('remove', ids, false);
    await flushAll();
    await flushAll();
    await flushAll();
    const sent = ops.mock.calls.map((c) => c[0]);
    expect(sent.every((b) => b.length <= LIST_BOUNDS.opsMax)).toBe(true);
    const flat = sent.flat();
    expect(flat).toHaveLength(ids.length * 2);
    expect(flat.slice(0, ids.length).every((o) => o.op === 'remove' && o.value)).toBe(true);
    expect(flat.slice(ids.length).every((o) => o.op === 'remove' && !o.value)).toBe(true);
  });

  it('keeps ops and retries after a network failure', async () => {
    vi.useFakeTimers();
    try {
      const ops = vi
        .fn<ShoppingApi['ops']>()
        .mockResolvedValueOnce({ ok: false, error: 'network' })
        .mockResolvedValue({ ok: true, body: shoppingBody(), ignored: 0 });
      const { sync } = setup({ get: vi.fn(), ops, generate: vi.fn() });
      sync.enqueue([{ op: 'check', id: 'a', value: true, at: Date.now() }]);
      await vi.advanceTimersByTimeAsync(0);
      expect(sync.getState().failed).toBe(true);
      expect(sync.getState().pending).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(3_100);
      expect(sync.getState().pending).toHaveLength(0);
      expect(sync.getState().failed).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('drops a batch the server rejects for good and flags ignored answers', async () => {
    const ops = vi
      .fn<ShoppingApi['ops']>()
      .mockResolvedValueOnce({ ok: false, error: { status: 400, code: 'INVALID_BODY' } })
      .mockResolvedValue({ ok: true, body: shoppingBody(), ignored: 1 });
    const { sync } = setup({ get: vi.fn(), ops, generate: vi.fn() });
    sync.enqueue([{ op: 'check', id: 'a', value: true, at: Date.now() }]);
    await flushAll();
    expect(sync.getState().pending).toHaveLength(0);
    // The error does not outlive the refetch that shows the real list.
    expect(sync.getState().failed).toBe(false);
    sync.enqueue([{ op: 'check', id: 'b', value: true, at: Date.now() }]);
    await flushAll();
    expect(sync.getState().ignored).toBe(true);
  });

  it('after dispose a pending request neither fills the cache nor sends or retries more', async () => {
    vi.useFakeTimers();
    try {
      let answer: (r: Awaited<ReturnType<ShoppingApi['ops']>>) => void = () => undefined;
      const ops = vi.fn<ShoppingApi['ops']>(
        () =>
          new Promise((r) => {
            answer = r;
          }),
      );
      const { sync, client } = setup({ get: vi.fn(), ops, generate: vi.fn() });
      sync.enqueue([{ op: 'check', id: 'a', value: true, at: Date.now() }]);
      sync.enqueue([{ op: 'check', id: 'b', value: true, at: Date.now() }]);
      sync.dispose();
      answer({ ok: true, body: shoppingBody(), ignored: 0 });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(client.getQueryData(shoppingKey)).toBeUndefined();
      expect(ops).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
      sync.enqueue([{ op: 'check', id: 'c', value: true, at: Date.now() }]);
      expect(sync.getState().pending).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a retry still fires with no screen subscribed', async () => {
    vi.useFakeTimers();
    try {
      const ops = vi
        .fn<ShoppingApi['ops']>()
        .mockResolvedValueOnce({ ok: false, error: { status: 503, code: 'X' } })
        .mockResolvedValue({ ok: true, body: shoppingBody(), ignored: 0 });
      const { sync } = setup({ get: vi.fn(), ops, generate: vi.fn() });
      const off = sync.subscribe(() => undefined);
      sync.enqueue([{ op: 'check', id: 'a', value: true, at: Date.now() }]);
      await vi.advanceTimersByTimeAsync(0);
      off();
      await vi.advanceTimersByTimeAsync(3_100);
      expect(ops).toHaveBeenCalledTimes(2);
      expect(sync.getState().pending).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a write cancels a poll in flight so its stale snapshot cannot land', async () => {
    const stale = shoppingBody({ items: [itemBody('a')] });
    const fresh = shoppingBody({ items: [itemBody('a', { checked: true })] });
    const ops = vi.fn<ShoppingApi['ops']>(() =>
      Promise.resolve({ ok: true, body: fresh, ignored: 0 }),
    );
    const { sync, client } = setup({ get: vi.fn(), ops, generate: vi.fn() });
    let slowDone = false;
    void client
      .query({
        queryKey: shoppingKey,
        queryFn: ({ signal }) =>
          new Promise((resolve) => {
            setTimeout(() => {
              slowDone = true;
              if (!signal.aborted) resolve(stale);
            }, 20);
          }),
      })
      .catch(() => undefined);
    sync.enqueue([{ op: 'check', id: 'a', value: true, at: Date.now() }]);
    await new Promise((r) => setTimeout(r, 50));
    expect(slowDone).toBe(true);
    expect(client.getQueryData(shoppingKey)).toEqual(fresh);
  });
});

describe('ListSync offline persistence (042f)', () => {
  const flushAll = () => new Promise((r) => setTimeout(r, 0));
  const failing = (): ShoppingApi => ({
    get: () => Promise.reject(new Error('offline')),
    ops: () => Promise.resolve({ ok: false, error: 'network' }),
    generate: () => Promise.resolve({ ok: false, error: 'network' }),
  });

  it('keeps queued ops and the product of an add across a restart, then sends them in order', async () => {
    const offline = new OfflineStore(memoryKeyValueStore());
    const first = new ListSync(failing(), new QueryClient(), offline);
    await first.hydrate('h1', 'u-a');
    first.setChecked('a', true);
    first.addProduct({
      key: 'food:leite-meio-gordo',
      name: 'Leite meio-gordo',
      aisle: 'dairy',
      unit: 'ml',
    } as never);
    await flushAll();
    first.dispose();
    expect((await offline.loadQueue('h1', 'u-a')).ops).toHaveLength(2);

    const fake = fakeShopping(shoppingBody({ items: [itemBody('a')] }));
    const second = new ListSync(fake, new QueryClient(), offline);
    await second.hydrate('h1', 'u-a');
    expect(second.product('food:leite-meio-gordo')?.name).toBe('Leite meio-gordo');
    await vi.waitFor(() => {
      expect(second.getState().pending).toHaveLength(0);
    });
    expect(fake.state.items.find((i) => i.id === 'a')?.checked).toBe(true);
    expect((await offline.loadQueue('h1', 'u-a')).ops).toEqual([]);
  });

  it('never loads or sends the queue of another household', async () => {
    const offline = new OfflineStore(memoryKeyValueStore());
    const first = new ListSync(failing(), new QueryClient(), offline);
    await first.hydrate('h1', 'u-a');
    first.setChecked('a', true);
    await flushAll();
    first.dispose();
    const api = fakeShopping();
    const other = new ListSync(api, new QueryClient(), offline);
    await other.hydrate('h2', 'u-a');
    await flushAll();
    expect(other.getState().pending).toEqual([]);
    expect(api.ops).not.toHaveBeenCalled();
  });

  it('a disposed queue writes nothing more, so a wipe on sign-out sticks', async () => {
    const offline = new OfflineStore(memoryKeyValueStore());
    const sync = new ListSync(failing(), new QueryClient(), offline);
    await sync.hydrate('h1', 'u-a');
    sync.setChecked('a', true);
    sync.dispose();
    await offline.wipe();
    await flushAll();
    expect((await offline.loadQueue('h1', 'u-a')).ops).toEqual([]);
  });

  it('a tap before the stored queue is read does not drop the stored ops', async () => {
    const kv = memoryKeyValueStore();
    const offline = new OfflineStore(kv);
    const first = new ListSync(failing(), new QueryClient(), offline);
    await first.hydrate('h1', 'u-a');
    first.setChecked('old', true);
    await flushAll();
    first.dispose();

    // A slow read: the shopper taps while the stored queue is still loading.
    let release: () => void = () => undefined;
    const slow = new OfflineStore({
      ...kv,
      get: async (key) => {
        await new Promise<void>((r) => {
          release = r;
        });
        return kv.get(key);
      },
    });
    const fake = fakeShopping(shoppingBody({ items: [itemBody('old'), itemBody('new')] }));
    const second = new ListSync(fake, new QueryClient(), slow);
    const hydrating = second.hydrate('h1', 'u-a');
    second.setChecked('new', true);
    await flushAll();
    expect(fake.ops).not.toHaveBeenCalled();
    release();
    await hydrating;
    await vi.waitFor(() => {
      expect(second.getState().pending).toHaveLength(0);
    });
    expect(fake.state.items.find((i) => i.id === 'old')?.checked).toBe(true);
    expect(fake.state.items.find((i) => i.id === 'new')?.checked).toBe(true);
  });

  it('drops exactly the sent ops when more are queued during a request', async () => {
    let answer: (v: Awaited<ReturnType<ShoppingApi['ops']>>) => void = () => undefined;
    const fake = fakeShopping(shoppingBody({ items: [itemBody('a')] }));
    const api: ShoppingApi = {
      ...fake,
      ops: () =>
        new Promise((r) => {
          answer = r;
        }),
    };
    const sync = new ListSync(api, new QueryClient(), null);
    sync.setChecked('a', true);
    sync.setChecked('b', true);
    const [sent] = sync.getState().pending;
    sync.enqueue([{ op: 'check', id: 'c', value: true, at: 5 }]);
    answer({ ok: true, body: shoppingBody(), ignored: 0 });
    await vi.waitFor(() => {
      expect(sync.getState().pending.map((o) => o.id)).toEqual(['b', 'c']);
    });
    expect(sent?.id).toBe('a');
  });

  it('never loads or sends the queue of another member of the same household', async () => {
    const offline = new OfflineStore(memoryKeyValueStore());
    const first = new ListSync(failing(), new QueryClient(), offline);
    await first.hydrate('h1', 'u-a');
    first.setChecked('a', true);
    await flushAll();
    first.dispose();
    const api = fakeShopping();
    const other = new ListSync(api, new QueryClient(), offline);
    await other.hydrate('h1', 'u-b');
    await flushAll();
    expect(other.getState().pending).toEqual([]);
    expect(api.ops).not.toHaveBeenCalled();
    // The record is gone, not just hidden.
    expect((await offline.loadQueue('h1', 'u-a')).ops).toEqual([]);
  });
});

describe('ListSync with a hung IndexedDB (042f review)', () => {
  const hung: KeyValueStore = {
    get: () => new Promise(() => undefined),
    set: () => new Promise(() => undefined),
    delete: () => new Promise(() => undefined),
  };

  it('sends writes after the timeout without storage', async () => {
    vi.useFakeTimers();
    try {
      const fake = fakeShopping(shoppingBody({ items: [itemBody('a')] }));
      const sync = new ListSync(fake, new QueryClient(), new OfflineStore(hung));
      void sync.hydrate('h1', 'u-a');
      sync.setChecked('a', true);
      expect(fake.ops).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(3_000);
      expect(fake.ops).toHaveBeenCalledTimes(1);
      expect(sync.getState().pending).toHaveLength(0);
      expect(fake.state.items.find((i) => i.id === 'a')?.checked).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a late storage answer does not resend ops already sent, but sends the older stored ones', async () => {
    vi.useFakeTimers();
    try {
      const kv = memoryKeyValueStore();
      const seed = new ListSync(
        { ...fakeShopping(), ops: () => Promise.resolve({ ok: false, error: 'network' }) },
        new QueryClient(),
        new OfflineStore(kv),
      );
      await seed.hydrate('h1', 'u-a');
      seed.setChecked('old', true);
      await vi.advanceTimersByTimeAsync(10);
      seed.dispose();

      let release: () => void = () => undefined;
      const slow: KeyValueStore = {
        ...kv,
        get: async (key) => {
          await new Promise<void>((r) => {
            release = r;
          });
          return kv.get(key);
        },
      };
      const fake = fakeShopping(shoppingBody({ items: [itemBody('old'), itemBody('new')] }));
      const sync = new ListSync(fake, new QueryClient(), new OfflineStore(slow));
      void sync.hydrate('h1', 'u-a');
      await vi.advanceTimersByTimeAsync(3_000);
      sync.setChecked('new', true);
      await vi.advanceTimersByTimeAsync(10);
      expect(fake.ops).toHaveBeenCalledTimes(1);
      release();
      await vi.advanceTimersByTimeAsync(10);
      expect(fake.ops).toHaveBeenCalledTimes(2);
      const sentIds = fake.ops.mock.calls.flatMap(([ops]) => ops.map((o) => o.id));
      expect(new Set(sentIds).size).toBe(sentIds.length);
      expect(fake.state.items.every((i) => i.checked)).toBe(true);
      expect(sync.getState().pending).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
