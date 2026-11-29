import { Outlet, useRouterState } from '@tanstack/react-router';
import { useState } from 'react';
import { BottomNav } from './BottomNav';
import { NavigatedContext } from './navigated';

export function AppLayout() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const [initial] = useState(pathname);
  return (
    <NavigatedContext value={pathname !== initial}>
      <main
        id="conteudo"
        tabIndex={-1}
        className="mx-auto max-w-xl p-4 pb-[calc(4.5rem+env(safe-area-inset-bottom))] focus:outline-none"
      >
        <Outlet />
      </main>
      <BottomNav />
    </NavigatedContext>
  );
}
