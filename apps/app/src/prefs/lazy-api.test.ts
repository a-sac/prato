import { defaultFoodPrefs } from '@prato/domain';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as realApi from './api';
import { createLazyPrefsApi } from './lazy-api';

// Pass-through by default; one test makes the adapter load fail once.
vi.mock('./api', async (importOriginal) => {
  const orig = await importOriginal<typeof realApi>();
  return { ...orig, createPrefsApi: vi.fn(orig.createPrefsApi) };
});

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

  it('a failed adapter load is not cached: the next call loads again', async () => {
    vi.mocked(realApi.createPrefsApi).mockImplementationOnce(() => {
      throw new Error('chunk load failed');
    });
    const fetchMock = vi.fn(() =>
      Promise.resolve(
        new Response(JSON.stringify({ prefs: defaultFoodPrefs(), rev: 1, planSlots: false }), {
          status: 200,
        }),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);
    const api = createLazyPrefsApi();
    await expect(api.get()).rejects.toThrow('chunk load failed');
    expect(await api.get()).toMatchObject({ rev: 1 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
