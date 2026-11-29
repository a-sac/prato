import { useEffect, useRef, useState } from 'react';
import { useRegisterSW } from 'virtual:pwa-register/react';
import { UpdateBanner } from './UpdateBanner';

export function PwaUpdate() {
  const [dismissed, setDismissed] = useState(false);
  const cleanup = useRef<(() => void) | undefined>(undefined);
  const {
    needRefresh: [needRefresh],
    updateServiceWorker,
  } = useRegisterSW({
    onRegisteredSW(_url, registration) {
      if (!registration) return;
      cleanup.current?.();
      const check = () => {
        if (document.visibilityState === 'visible') void registration.update();
      };
      document.addEventListener('visibilitychange', check);
      cleanup.current = () => {
        document.removeEventListener('visibilitychange', check);
      };
    },
  });
  useEffect(
    () => () => {
      cleanup.current?.();
      cleanup.current = undefined;
    },
    [],
  );
  return (
    <UpdateBanner
      visible={needRefresh && !dismissed}
      onUpdate={() => void updateServiceWorker(true)}
      onLater={() => {
        setDismissed(true);
      }}
    />
  );
}
