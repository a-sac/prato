import { defaultFoodPrefs } from '@prato/domain';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLazyPrefsApi } from './lazy-api';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('createLazyPrefsApi', () => {
  it('loads the real adapter on first use and passes get and ops through', async () => {
    const fetchMock = vi.fn((url: string) =>
      Promise.resolve(
        new Response(
          JSON.stringify(
            url.endsWith('/ops')
              ? { code: 'PREFS_INVALID' }
              : { prefs: defaultFoodPrefs(), rev: 3, planSlots: false },
          ),
          { status: url.endsWith('/ops') ? 400 : 200 },
        ),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);
    const api = createLazyPrefsApi();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await api.get()).toMatchObject({ rev: 3, planSlots: false });
    expect(await api.ops([{ op: 'setAvoidTag', tag: 'raw', avoid: true }])).toEqual({
      ok: false,
      error: { status: 400, code: 'PREFS_INVALID' },
    });
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual([
      '/api/me/food-prefs',
      '/api/me/food-prefs/ops',
    ]);
  });
});
