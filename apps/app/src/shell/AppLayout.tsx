import { Outlet } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { useSessionWatch } from '@/auth/session-watch';
import { LoadingState, RouteError } from '@/components/states';
import { BottomNav } from './BottomNav';

function AppMain({ children, nav = false }: { children: ReactNode; nav?: boolean }) {
  return (
    <main
      id="conteudo"
      tabIndex={-1}
      className={`mx-auto max-w-xl p-4 pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))] focus:outline-none ${nav ? 'pb-[calc(var(--prato-nav-offset)+0.5rem)]' : ''}`}
    >
      {children}
    </main>
  );
}

export function AppLayout() {
  const generation = useSessionWatch();
  return (
    <>
      <AppMain nav>
        <Outlet key={generation} />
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
