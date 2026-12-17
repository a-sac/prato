import { Outlet } from '@tanstack/react-router';
import { t } from '@/i18n';

/** Public auth screens: app name header, one `main`, no bottom nav. */
export function AuthLayout() {
  return (
    <>
      <header className="mx-auto flex max-w-md items-center pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))] pt-6">
        <p className="font-display text-xl text-ink">{t('app.name')}</p>
      </header>
      <main
        id="conteudo"
        tabIndex={-1}
        className="mx-auto flex max-w-md flex-col gap-4 p-4 pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))] focus:outline-none"
      >
        <Outlet />
      </main>
    </>
  );
}
