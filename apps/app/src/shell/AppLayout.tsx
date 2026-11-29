import { Outlet } from '@tanstack/react-router';
import { BottomNav } from './BottomNav';

export function AppLayout() {
  return (
    <>
      <main
        id="conteudo"
        tabIndex={-1}
        className="mx-auto max-w-xl p-4 pb-[calc(4.5rem+env(safe-area-inset-bottom))] focus:outline-none"
      >
        <Outlet />
      </main>
      <BottomNav />
    </>
  );
}
