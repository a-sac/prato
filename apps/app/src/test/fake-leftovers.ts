import { vi } from 'vitest';
import type { LeftoversApi } from '@/me/leftovers';

/** Fake `LeftoversApi` over one server value; every call succeeds unless overridden. */
export function fakeLeftovers(initial = true) {
  const server = { eatsLeftovers: initial };
  const get = vi.fn<LeftoversApi['get']>(() => Promise.resolve({ ...server }));
  const set = vi.fn<LeftoversApi['set']>((eatsLeftovers) => {
    server.eatsLeftovers = eatsLeftovers;
    return Promise.resolve({ ok: true, leftovers: { eatsLeftovers } });
  });
  return { get, set, server } satisfies LeftoversApi & { server: { eatsLeftovers: boolean } };
}
