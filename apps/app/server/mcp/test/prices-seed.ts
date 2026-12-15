/**
 * Synthetic price fixtures for the `prices` MCP tests (spec 063): stores, custom products, list
 * items and prices, all through the app's own routes so the data is what the app would write.
 */
import { api, type Requester } from '../../http/test/api.ts';

export interface Who {
  app: Requester;
  cookie: string;
}

const json = async <T>(res: Response): Promise<T> => (await res.json()) as T;
export const uuid = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

export async function mkStore(who: Who, name: string): Promise<string> {
  const res = await api(who.app, 'POST', '/api/stores', { cookie: who.cookie, body: { name } });
  return (await json<{ store: { id: string } }>(res)).store.id;
}

/** A household product by name; returns its key. */
export async function mkProduct(who: Who, name: string): Promise<string> {
  const res = await api(who.app, 'POST', '/api/products', { cookie: who.cookie, body: { name } });
  const body = await json<{ product?: { key: string } }>(res);
  if (!body.product)
    throw new Error(`product ${String(res.status)} ${JSON.stringify(body)} ${name}`);
  return body.product.key;
}

export async function addItem(who: Who, n: number, key: string, at: number): Promise<void> {
  const res = await api(who.app, 'POST', '/api/shopping/ops', {
    cookie: who.cookie,
    body: { ops: [{ op: 'add', id: uuid(n), key, at }] },
  });
  if (res.status !== 200) throw new Error(`add failed ${String(res.status)}`);
}

export async function setPrice(
  who: Who,
  storeId: string,
  key: string,
  priceCents: number,
  observedOn?: string,
  packSize = 1000,
): Promise<void> {
  const res = await api(who.app, 'POST', '/api/prices', {
    cookie: who.cookie,
    body: { storeId, key, packSize, priceCents, ...(observedOn ? { observedOn } : {}) },
  });
  if (res.status !== 201) throw new Error(`price failed ${String(res.status)}`);
}
