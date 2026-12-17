import { vi } from 'vitest';
import type { PortionApi } from '@/me/portion';

/** Fake `PortionApi` over one server value; every call succeeds unless overridden. */
export function fakePortion(initial = 1) {
  const server = { scale: initial };
  const get = vi.fn<PortionApi['get']>(() => Promise.resolve({ ...server }));
  const set = vi.fn<PortionApi['set']>((scale) => {
    server.scale = scale;
    return Promise.resolve({ ok: true, portion: { scale } });
  });
  return { get, set, server } satisfies PortionApi & { server: { scale: number } };
}
