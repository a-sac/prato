import { useState } from 'react';

interface RegisterOptions {
  onRegisteredSW?: (url: string, registration: ServiceWorkerRegistration | undefined) => void;
}

/** Controllable fake of `virtual:pwa-register/react` for tests. */
export const pwaStub = {
  needRefresh: false,
  updateServiceWorker: (reload?: boolean) => Promise.resolve(reload),
  registration: { update: () => Promise.resolve() } as unknown as ServiceWorkerRegistration,
};

export function useRegisterSW(options?: RegisterOptions) {
  const [registered, setRegistered] = useState(false);
  if (!registered) {
    setRegistered(true);
    options?.onRegisteredSW?.('/sw.js', pwaStub.registration);
  }
  return {
    needRefresh: [pwaStub.needRefresh, () => undefined] as const,
    offlineReady: [false, () => undefined] as const,
    updateServiceWorker: (reload?: boolean) => pwaStub.updateServiceWorker(reload),
  };
}
