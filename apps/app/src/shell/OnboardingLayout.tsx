import { Outlet } from '@tanstack/react-router';
import { useSessionWatch } from '@/auth/session-watch';
import { t } from '@/i18n';

/**
 * Criar casa and Aceitar convite (spec 012c): signed in, no household yet, no bottom nav. The
 * column fills the viewport so a screen can keep its primary action in the lower half (DR-5).
 */
export function OnboardingLayout() {
  useSessionWatch();
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="mx-auto flex w-full max-w-md items-center pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))] pt-6">
        <p className="font-display text-xl text-ink">{t('app.name')}</p>
      </header>
      <main
        id="conteudo"
        tabIndex={-1}
        className="mx-auto flex w-full max-w-md flex-1 flex-col gap-4 p-4 pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))] focus:outline-none"
      >
        <Outlet />
      </main>
    </div>
  );
}
