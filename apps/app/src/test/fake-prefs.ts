import { applyFoodPrefsOps, defaultFoodPrefs, loadFoodPrefs } from '@prato/domain';
import type { FoodPrefs, FoodPrefsOp } from '@prato/domain';
import { vi } from 'vitest';
import { parsePrefsGet, parsePrefsWrite } from '@/prefs/api';
import type { PrefsApi, PrefsOpsResult } from '@/prefs/api';

/** Synthetic catalog food ids the fake accepts in `setExcludedFood`. */
export const FAKE_FOOD_IDS = ['food-a', 'food-b'];

/**
 * Fake `PrefsApi` running the real domain `applyFoodPrefsOps` over an in-memory document, so it
 * cannot drift from 028a's rules. Bodies go through the real parsers.
 */
export function fakePrefs(
  initial: FoodPrefs = defaultFoodPrefs(),
  { planSlots = false }: { planSlots?: boolean } = {},
) {
  const loaded = loadFoodPrefs(structuredClone(initial));
  if (!loaded.ok) throw new Error('fakePrefs: invalid initial prefs');
  const state = { prefs: loaded.value, rev: 0, planSlots };
  const get = vi.fn<PrefsApi['get']>(() =>
    Promise.resolve(
      parsePrefsGet({ prefs: structuredClone(state.prefs), rev: state.rev, planSlots }),
    ),
  );
  const ops = vi.fn<PrefsApi['ops']>((list: FoodPrefsOp[]): Promise<PrefsOpsResult> => {
    const next = applyFoodPrefsOps(state.prefs, list, {
      isFood: (id) => FAKE_FOOD_IDS.includes(id),
    });
    if (!next.ok)
      return Promise.resolve({ ok: false, error: { status: 400, code: 'PREFS_INVALID' } });
    state.prefs = next.value;
    state.rev += 1;
    return Promise.resolve({
      ok: true,
      ...parsePrefsWrite({ prefs: structuredClone(next.value), rev: state.rev }),
    });
  });
  return { get, ops, state };
}
