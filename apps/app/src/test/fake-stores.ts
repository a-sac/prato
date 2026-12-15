import { vi } from 'vitest';
import {
  StoresLoadError,
  type Store,
  type StoreProduct,
  type StoresApi,
} from '@/shopping/stores-api';

/** An in-memory `StoresApi` that behaves like 060b (normalised-name clashes, archive and restore). */
export function fakeStores(initial: Store[] = [], products: Record<string, StoreProduct[]> = {}) {
  const live = [...initial];
  const archived: Store[] = [];
  let n = 0;
  const key = (name: string) => name.trim().toLowerCase();
  const prices = { ...products };
  const api: StoresApi = {
    prices: vi.fn<StoresApi['prices']>((id) => {
      const store = live.find((x) => x.id === id);
      if (!store) return Promise.reject(new StoresLoadError(404));
      return Promise.resolve({ store, products: [...(prices[id] ?? [])] });
    }),
    recordPrice: vi.fn<StoresApi['recordPrice']>(() =>
      Promise.resolve({ ok: true, storeProductId: 'sp-new' }),
    ),
    deletePrice: vi.fn<StoresApi['deletePrice']>(() => Promise.resolve({ ok: true as const })),
    list: vi.fn<StoresApi['list']>(() =>
      Promise.resolve([...live].sort((a, b) => a.name.localeCompare(b.name, 'pt-PT'))),
    ),
    create: vi.fn<StoresApi['create']>((name) => {
      const same = live.find((x) => key(x.name) === key(name));
      if (same) return Promise.resolve({ ok: true, store: same, created: false });
      const back = archived.findIndex((x) => key(x.name) === key(name));
      if (back >= 0) {
        const [store] = archived.splice(back, 1);
        if (store) {
          live.push(store);
          return Promise.resolve({ ok: true, store, created: false });
        }
      }
      if (live.length >= 20) {
        return Promise.resolve({ ok: false, error: { status: 409, code: 'STORE_LIMIT' } });
      }
      const store = {
        id: `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
        name: name.trim(),
      };
      live.push(store);
      return Promise.resolve({ ok: true, store, created: true });
    }),
    rename: vi.fn<StoresApi['rename']>((id, name) => {
      const clash = [...live, ...archived].find((x) => x.id !== id && key(x.name) === key(name));
      if (clash) {
        const code = live.includes(clash) ? 'STORE_NAME_TAKEN' : 'STORE_NAME_ARCHIVED';
        return Promise.resolve({ ok: false, error: { status: 409, code } });
      }
      const at = live.findIndex((x) => x.id === id);
      if (at < 0)
        return Promise.resolve({ ok: false, error: { status: 404, code: 'STORE_NOT_FOUND' } });
      const store = { id, name: name.trim() };
      live[at] = store;
      return Promise.resolve({ ok: true, store, created: false });
    }),
    archive: vi.fn<StoresApi['archive']>((id) => {
      const at = live.findIndex((x) => x.id === id);
      if (at < 0)
        return Promise.resolve({ ok: false, error: { status: 404, code: 'STORE_NOT_FOUND' } });
      archived.push(...live.splice(at, 1));
      return Promise.resolve({ ok: true as const });
    }),
  };
  return api;
}
