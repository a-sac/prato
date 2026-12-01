import { useQuery } from '@tanstack/react-query';
import { Outlet, getRouteApi, useRouter } from '@tanstack/react-router';
import { useEffect } from 'react';
import type { ReactNode } from 'react';
import { HOME } from '@/auth/continuation';
import { meQuery } from '@/auth/session';
import { LoadingState, RouteError } from '@/components/states';
import { BottomNav } from './BottomNav';

/** Where a signed-out visitor goes: Entrar, with `next` unless the target is exactly `/hoje`. */
export function entrarRedirect(href: string) {
  return {
    to: '/entrar',
    search: href === HOME ? {} : { next: href },
    replace: true,
  } as const;
}

const appRoute = getRouteApi('/_app');

function AppMain({ children, nav = false }: { children: ReactNode; nav?: boolean }) {
  return (
    <main
      id="conteudo"
      tabIndex={-1}
      className={`mx-auto max-w-xl p-4 focus:outline-none ${nav ? 'pb-[calc(4.5rem+env(safe-area-inset-bottom))]' : ''}`}
    >
      {children}
    </main>
  );
}

/** Signs the tab out when the `me` entry turns `null` (other tab, expiry, revocation). */
function useSessionWatch() {
  const router = useRouter();
  const { auth } = appRoute.useRouteContext();
  const { data } = useQuery(meQuery(auth));
  useEffect(() => {
    if (data !== null) return;
    // Read once: the pending location changes while this navigation runs.
    const { resolvedLocation, location } = router.state;
    void router.navigate(entrarRedirect((resolvedLocation ?? location).href));
  }, [data, router]);
}

export function AppLayout() {
  useSessionWatch();
  return (
    <>
      <AppMain nav>
        <Outlet />
      </AppMain>
      <BottomNav />
    </>
  );
}

export function AppPending() {
  return (
    <AppMain>
      <LoadingState />
    </AppMain>
  );
}

/** The session check failed (network, 5xx, malformed): no redirect and no tab content. */
export function AppError() {
  return (
    <AppMain>
      <RouteError />
    </AppMain>
  );
}
