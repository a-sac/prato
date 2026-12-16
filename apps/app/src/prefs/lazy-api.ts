/**
 * The router's default `PrefsApi` (spec 028): a thin proxy that loads `./api` (and the domain's
 * `loadFoodPrefs` behind it) on first use, so neither sits in the entry chunk (ADR-114). Only the
 * lazy Preferências screen calls it.
 */
import type { PrefsApi } from './api';

export function createLazyPrefsApi(): PrefsApi {
  let api: Promise<PrefsApi> | undefined;
  // A failed chunk load must not stick: clear it so Retry (or the next write) tries again.
  const load = () =>
    (api ??= import('./api')
      .then((m) => m.createPrefsApi())
      .catch((e: unknown) => {
        api = undefined;
        throw e;
      }));
  return {
    get: async () => (await load()).get(),
    ops: async (ops) => (await load()).ops(ops),
  };
}
