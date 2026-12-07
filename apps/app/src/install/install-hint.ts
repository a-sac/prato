import { useSyncExternalStore } from 'react';

/** Spec 014a: client-only "install to home screen" state. No person data; device-level dismissal. */

export const DISMISS_KEY = 'prato.installHint.dismissed';

export interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<unknown>;
  userChoice?: Promise<{ outcome?: string } | undefined>;
}

/** The slice of `window` this store reads, so tests can inject a fake. */
export interface InstallEnv {
  matchMedia: (query: string) => { matches: boolean };
  navigator: {
    standalone?: boolean;
    userAgent: string;
    platform?: string;
    maxTouchPoints?: number;
  };
  /** A getter, because merely reading `window.localStorage` can throw. */
  getStorage: () => Pick<Storage, 'getItem' | 'setItem'>;
  addEventListener: (type: string, listener: (event: Event) => void) => void;
}

/** `menu`: the native prompt was declined, so only a hint to use the browser menu remains. */
export type InstallMode = 'prompt' | 'ios' | 'menu' | 'none';

export interface InstallSnapshot {
  /** `none` when installed or when no install path exists (AC1, AC6). */
  mode: InstallMode;
  /** The Hoje card: a prompt or iOS path exists and it was not dismissed. */
  showCard: boolean;
  /** The Eu row: an install path exists; dismissal does not hide it. */
  showRow: boolean;
}

export interface InstallStore {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => InstallSnapshot;
  dismiss: () => void;
  /** Chromium only: shows the browser prompt and clears the kept event. */
  install: () => Promise<void>;
}

function isStandalone(env: InstallEnv): boolean {
  return env.matchMedia('(display-mode: standalone)').matches || env.navigator.standalone === true;
}

function isIos(env: InstallEnv): boolean {
  const { userAgent, platform, maxTouchPoints } = env.navigator;
  if (/iPhone|iPad|iPod/.test(userAgent)) return true;
  // iPadOS reports a desktop Mac user agent.
  return platform === 'MacIntel' && (maxTouchPoints ?? 0) > 1;
}

function readDismissed(env: InstallEnv): boolean {
  try {
    return env.getStorage().getItem(DISMISS_KEY) === '1';
  } catch {
    return false;
  }
}

export function createInstallStore(env: InstallEnv): InstallStore {
  let kept: BeforeInstallPromptEvent | null = null;
  let installed = false;
  let declined = false;
  let dismissed = readDismissed(env);
  const listeners = new Set<() => void>();
  let snapshot: InstallSnapshot = { mode: 'none', showCard: false, showRow: false };

  const compute = (): InstallSnapshot => {
    let mode: InstallMode = 'none';
    if (!installed && !isStandalone(env)) {
      if (kept) mode = 'prompt';
      else if (declined) mode = 'menu';
      else if (isIos(env)) mode = 'ios';
    }
    return {
      mode,
      showCard: (mode === 'prompt' || mode === 'ios') && !dismissed,
      showRow: mode !== 'none',
    };
  };

  const update = () => {
    const next = compute();
    if (
      next.mode === snapshot.mode &&
      next.showCard === snapshot.showCard &&
      next.showRow === snapshot.showRow
    )
      return;
    snapshot = next;
    for (const l of listeners) l();
  };

  env.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    kept = event as BeforeInstallPromptEvent;
    update();
  });
  env.addEventListener('appinstalled', () => {
    installed = true;
    kept = null;
    update();
  });
  snapshot = compute();

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => snapshot,
    dismiss() {
      dismissed = true;
      try {
        env.getStorage().setItem(DISMISS_KEY, '1');
      } catch {
        // The dismissal still holds for this session.
      }
      update();
    },
    async install() {
      const event = kept;
      if (!event) return;
      kept = null;
      try {
        await event.prompt();
        const choice = await event.userChoice;
        if (choice?.outcome === 'dismissed') declined = true;
      } catch {
        // A rejected prompt (e.g. already used) falls back to the menu hint.
        declined = true;
      }
      update();
    },
  };
}

let defaultStore: InstallStore | null = null;

/** Called from `main.tsx` before render, so an early `beforeinstallprompt` is not missed. */
export function registerInstallListeners(): InstallStore {
  defaultStore ??= createInstallStore({
    matchMedia: (q) =>
      typeof window.matchMedia === 'function' ? window.matchMedia(q) : { matches: false },
    navigator: window.navigator,
    getStorage: () => window.localStorage,
    addEventListener: (type, listener) => {
      window.addEventListener(type, listener);
    },
  });
  return defaultStore;
}

export function useInstallHint(store: InstallStore = registerInstallListeners()) {
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  return { ...snapshot, dismiss: store.dismiss, install: store.install };
}
