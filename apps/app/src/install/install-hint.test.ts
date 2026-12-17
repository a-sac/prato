import { describe, expect, it, vi } from 'vitest';
import { DISMISS_KEY, createInstallStore, type InstallEnv } from './install-hint';

const IOS_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)';
const CHROME_UA = 'Mozilla/5.0 (Linux; Android 14) Chrome/120';

function fakeEnv(
  over: {
    standalone?: boolean;
    navStandalone?: boolean;
    ua?: string;
    storage?: Pick<Storage, 'getItem' | 'setItem'> | 'throws';
  } = {},
) {
  const handlers = new Map<string, (e: Event) => void>();
  const data = new Map<string, string>();
  const storage =
    over.storage === 'throws'
      ? {
          getItem: () => {
            throw new Error('denied');
          },
          setItem: () => {
            throw new Error('denied');
          },
        }
      : (over.storage ?? {
          getItem: (k: string) => data.get(k) ?? null,
          setItem: (k: string, v: string) => void data.set(k, v),
        });
  const env: InstallEnv = {
    matchMedia: () => ({ matches: over.standalone ?? false }),
    navigator: {
      userAgent: over.ua ?? CHROME_UA,
      ...(over.navStandalone === undefined ? {} : { standalone: over.navStandalone }),
    },
    getStorage: () => storage,
    addEventListener: (type, fn) => void handlers.set(type, fn),
  };
  const fire = (type: string, event: Event = new Event(type)) => handlers.get(type)?.(event);
  return { env, fire, data };
}

function promptEvent() {
  const event = new Event('beforeinstallprompt', { cancelable: true });
  const prompt = vi.fn(() => Promise.resolve({ outcome: 'accepted' }));
  return Object.assign(event, { prompt });
}

describe('install hint store (014a)', () => {
  it('AC6: no prompt and not iOS shows nothing', () => {
    const { env } = fakeEnv();
    expect(createInstallStore(env).getSnapshot()).toEqual({
      mode: 'none',
      showCard: false,
      showRow: false,
    });
  });

  it('AC5: iOS shows card and row in steps mode', () => {
    const { env } = fakeEnv({ ua: IOS_UA });
    expect(createInstallStore(env).getSnapshot()).toEqual({
      mode: 'ios',
      showCard: true,
      showRow: true,
    });
  });

  it('AC5: iPadOS with a desktop user agent counts as iOS', () => {
    const { env } = fakeEnv({ ua: 'Mozilla/5.0 (Macintosh)' });
    env.navigator.platform = 'MacIntel';
    env.navigator.maxTouchPoints = 5;
    expect(createInstallStore(env).getSnapshot().mode).toBe('ios');
  });

  it('AC1: standalone (matchMedia or navigator.standalone) hides everything', () => {
    for (const over of [
      { standalone: true, ua: IOS_UA },
      { navStandalone: true, ua: IOS_UA },
    ]) {
      const { env, fire } = fakeEnv(over);
      const store = createInstallStore(env);
      fire('beforeinstallprompt', promptEvent());
      expect(store.getSnapshot().mode).toBe('none');
    }
  });

  it('AC4: beforeinstallprompt is kept and prevented; install prompts once and clears it', async () => {
    const { env, fire } = fakeEnv();
    const store = createInstallStore(env);
    const listener = vi.fn();
    store.subscribe(listener);
    const event = promptEvent();
    fire('beforeinstallprompt', event);
    expect(event.defaultPrevented).toBe(true);
    expect(store.getSnapshot()).toEqual({ mode: 'prompt', showCard: true, showRow: true });
    expect(listener).toHaveBeenCalledTimes(1);
    await store.install();
    expect(event.prompt).toHaveBeenCalledTimes(1);
    expect(store.getSnapshot().mode).toBe('none');
    await store.install();
    expect(event.prompt).toHaveBeenCalledTimes(1);
  });

  it('AC4: appinstalled hides card and row', () => {
    const { env, fire } = fakeEnv({ ua: IOS_UA });
    const store = createInstallStore(env);
    fire('appinstalled');
    expect(store.getSnapshot()).toEqual({ mode: 'none', showCard: false, showRow: false });
  });

  it('AC2: dismiss hides the card only, stores the flag, and survives a new store', () => {
    const { env, data } = fakeEnv({ ua: IOS_UA });
    const store = createInstallStore(env);
    store.dismiss();
    expect(data.get(DISMISS_KEY)).toBe('1');
    expect(store.getSnapshot()).toEqual({ mode: 'ios', showCard: false, showRow: true });
    expect(createInstallStore(env).getSnapshot().showCard).toBe(false);
  });

  it('AC2: a throwing localStorage still dismisses for the session', () => {
    const { env } = fakeEnv({ ua: IOS_UA, storage: 'throws' });
    const store = createInstallStore(env);
    expect(store.getSnapshot().showCard).toBe(true);
    store.dismiss();
    expect(store.getSnapshot().showCard).toBe(false);
  });
});
