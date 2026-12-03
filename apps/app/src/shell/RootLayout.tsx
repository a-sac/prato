import { Outlet, useRouterState } from '@tanstack/react-router';
import { useMemo, useRef, useState } from 'react';
import { OfflineBanner } from '@/components/states';
import { SkipLink } from './SkipLink';
import { NavigatedContext } from './navigated';

export function RootLayout() {
  const pathname = useRouterState({
    select: (s) => s.resolvedLocation?.pathname ?? s.location.pathname,
  });
  const [prev, setPrev] = useState(pathname);
  const [navId, setNavId] = useState(0);
  const handled = useRef(0);
  if (prev !== pathname) {
    setPrev(pathname);
    setNavId(navId + 1);
  }
  const value = useMemo(() => ({ id: navId, handled }), [navId]);
  return (
    <NavigatedContext value={value}>
      <SkipLink />
      <OfflineBanner />
      <Outlet />
    </NavigatedContext>
  );
}
