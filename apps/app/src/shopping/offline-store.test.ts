import { describe, expect, it } from 'vitest';
import { itemBody, shoppingBody } from '@/test/fake-shopping';
import { OfflineStore, memoryKeyValueStore } from './offline-store';

const OP = { op: 'check', id: 'a', value: true, at: 1_000 } as const;

describe('OfflineStore (042f)', () => {
  it('round-trips the queue, the products of queued adds and the snapshot', async () => {
    const store = new OfflineStore(memoryKeyValueStore());
    const snapshot = shoppingBody({ items: [itemBody('a')] });
    await store.saveQueue('h1', {
      ops: [OP, { op: 'add', id: 'n', key: 'food:leite', at: 2_000 }],
      products: { 'food:leite': { name: 'Leite', aisle: 'dairy', unit: 'ml' } },
    });
    await store.saveSnapshot('h1', snapshot);
    const queue = await store.loadQueue('h1');
    expect(queue.ops).toHaveLength(2);
    expect(queue.products['food:leite']?.name).toBe('Leite');
    expect(await store.loadSnapshot('h1')).toEqual(snapshot);
  });

  it('never reads a record of another household', async () => {
    const store = new OfflineStore(memoryKeyValueStore());
    await store.saveQueue('h1', { ops: [OP], products: {} });
    await store.saveSnapshot('h1', shoppingBody());
    expect((await store.loadQueue('h2')).ops).toEqual([]);
    expect(await store.loadSnapshot('h2')).toBeNull();
  });

  it('wipe removes everything', async () => {
    const store = new OfflineStore(memoryKeyValueStore());
    await store.saveQueue('h1', { ops: [OP], products: {} });
    await store.saveSnapshot('h1', shoppingBody());
    await store.wipe();
    expect((await store.loadQueue('h1')).ops).toEqual([]);
    expect(await store.loadSnapshot('h1')).toBeNull();
  });

  it('a write queued before a wipe cannot come back after it', async () => {
    const store = new OfflineStore(memoryKeyValueStore());
    void store.saveQueue('h1', { ops: [OP], products: {} });
    await store.wipe();
    expect((await store.loadQueue('h1')).ops).toEqual([]);
  });

  it('treats malformed storage as empty and drops malformed ops', async () => {
    const kv = memoryKeyValueStore();
    const store = new OfflineStore(kv);
    await kv.set('shopping.v1', '{not json');
    expect((await store.loadQueue('h1')).ops).toEqual([]);
    await kv.set(
      'shopping.v1',
      JSON.stringify({
        householdId: 'h1',
        ops: [
          OP,
          { op: 'check', id: 1 },
          { op: 'nope' },
          { op: 'add', id: 'x', key: 'bad', at: 1 },
        ],
        snapshot: { weeks: 'x' },
      }),
    );
    expect((await store.loadQueue('h1')).ops).toEqual([OP]);
    expect(await store.loadSnapshot('h1')).toBeNull();
  });
});
