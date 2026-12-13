import { describe, expect, it } from 'vitest';
import { itemBody, shoppingBody } from '@/test/fake-shopping';
import { OfflineStore, memoryKeyValueStore } from './offline-store';

const OP = { op: 'check', id: 'a', value: true, at: 1_000 } as const;

describe('OfflineStore (042f)', () => {
  it('round-trips the queue, the products of queued adds and the snapshot', async () => {
    const store = new OfflineStore(memoryKeyValueStore());
    const snapshot = shoppingBody({ items: [itemBody('a')] });
    await store.saveQueue('h1', 'u-a', {
      ops: [OP, { op: 'add', id: 'n', key: 'food:leite', at: 2_000 }],
      products: { 'food:leite': { name: 'Leite', aisle: 'dairy', unit: 'ml' } },
    });
    await store.saveSnapshot('h1', 'u-a', snapshot);
    const queue = await store.loadQueue('h1', 'u-a');
    expect(queue.ops).toHaveLength(2);
    expect(queue.products['food:leite']?.name).toBe('Leite');
    expect(await store.loadSnapshot('h1', 'u-a')).toEqual(snapshot);
  });

  it('never reads a record of another household', async () => {
    const store = new OfflineStore(memoryKeyValueStore());
    await store.saveQueue('h1', 'u-a', { ops: [OP], products: {} });
    await store.saveSnapshot('h1', 'u-a', shoppingBody());
    expect((await store.loadQueue('h2', 'u-a')).ops).toEqual([]);
    expect(await store.loadSnapshot('h2', 'u-a')).toBeNull();
  });

  it('wipe removes everything', async () => {
    const store = new OfflineStore(memoryKeyValueStore());
    await store.saveQueue('h1', 'u-a', { ops: [OP], products: {} });
    await store.saveSnapshot('h1', 'u-a', shoppingBody());
    await store.wipe();
    expect((await store.loadQueue('h1', 'u-a')).ops).toEqual([]);
    expect(await store.loadSnapshot('h1', 'u-a')).toBeNull();
  });

  it('a write queued before a wipe cannot come back after it', async () => {
    const store = new OfflineStore(memoryKeyValueStore());
    void store.saveQueue('h1', 'u-a', { ops: [OP], products: {} });
    await store.wipe();
    expect((await store.loadQueue('h1', 'u-a')).ops).toEqual([]);
  });

  it('treats malformed storage as empty and drops malformed ops', async () => {
    const kv = memoryKeyValueStore();
    const store = new OfflineStore(kv);
    await kv.set('shopping.v1', '{not json');
    expect((await store.loadQueue('h1', 'u-a')).ops).toEqual([]);
    await kv.set(
      'shopping.v1',
      JSON.stringify({
        householdId: 'h1',
        userId: 'u-a',
        ops: [
          OP,
          { op: 'check', id: 1 },
          { op: 'nope' },
          { op: 'add', id: 'x', key: 'bad', at: 1 },
        ],
        snapshot: { weeks: 'x' },
      }),
    );
    expect((await store.loadQueue('h1', 'u-a')).ops).toEqual([OP]);
    expect(await store.loadSnapshot('h1', 'u-a')).toBeNull();
  });

  it('never reads a record of another member of the same household, and deletes it', async () => {
    const kv = memoryKeyValueStore();
    const store = new OfflineStore(kv);
    await store.saveQueue('h1', 'u-a', { ops: [OP], products: {} });
    expect((await store.loadQueue('h1', 'u-b')).ops).toEqual([]);
    expect(await kv.get('shopping.v1')).toBeUndefined();
    expect((await store.loadQueue('h1', 'u-a')).ops).toEqual([]);
  });

  it('skips stored products with an unknown aisle or unit or a bad name', async () => {
    const kv = memoryKeyValueStore();
    await new OfflineStore(kv).saveQueue('h1', 'u-a', { ops: [], products: {} });
    const raw = JSON.parse((await kv.get('shopping.v1')) ?? '{}') as Record<string, unknown>;
    raw.products = {
      'food:ok': { name: 'Leite', aisle: 'dairy', unit: 'ml' },
      'food:aisle': { name: 'X', aisle: 'nope', unit: 'ml' },
      'food:unit': { name: 'X', aisle: 'dairy', unit: 'nope' },
      'food:missing': { name: 'X' },
      'food:empty': { name: '  ', aisle: 'dairy', unit: 'ml' },
    };
    await kv.set('shopping.v1', JSON.stringify(raw));
    const { products } = await new OfflineStore(kv).loadQueue('h1', 'u-a');
    expect(Object.keys(products)).toEqual(['food:ok']);
  });

  it('round-trips the product rows and drops malformed ones as a whole', async () => {
    const kv = memoryKeyValueStore();
    const store = new OfflineStore(kv);
    const row = {
      key: 'name:x',
      custom: { name: 'X', aisle: 'other' },
      usage: { freq: 1, lastWeek: null },
      recurring: null,
    } as const;
    await store.saveProducts('h1', 'u-a', [row]);
    expect(await store.loadProducts('h1', 'u-a')).toEqual([row]);
    const raw = JSON.parse((await kv.get('shopping.v1')) ?? '{}') as Record<string, unknown>;
    raw.productRows = [{ key: 'bad' }];
    await kv.set('shopping.v1', JSON.stringify(raw));
    expect(await store.loadProducts('h1', 'u-a')).toBeNull();
  });
});
