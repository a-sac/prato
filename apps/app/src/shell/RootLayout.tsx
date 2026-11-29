import { Outlet, useRouterState } from '@tanstack/react-router';
import { useState } from 'react';
import { OfflineBanner } from '@/components/states';
import { SkipLink } from './SkipLink';
import { NavigatedContext } from './navigated';

export function RootLayout() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const [prev, setPrev] = useState(pathname);
  const [navigated, setNavigated] = useState(false);
  // Sticky: once any client-side navigation happened, it stays true (incl. returning to the entry route).
  if (prev !== pathname) {
    setPrev(pathname);
    setNavigated(true);
  }
  return (
    <NavigatedContext value={navigated}>
      <SkipLink />
      <OfflineBanner />
      <Outlet />
    </NavigatedContext>
  );
}
