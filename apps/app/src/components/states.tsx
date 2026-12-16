import { useRouter } from '@tanstack/react-router';
import { WifiOff } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { t } from '@/i18n';
import { NoticeBox } from '@/components/notice';
import { useOnline } from '@/lib/use-online';
import { useFocusOnNavigation } from '@/shell/navigated';

function SkeletonBody() {
  return (
    <>
      <p className="text-ink-muted">{t('states.loading')}</p>
      <div aria-hidden="true" className="flex flex-col gap-3">
        <div className="h-6 w-2/3 animate-pulse rounded-input bg-surface-2" />
        <div className="h-24 animate-pulse rounded-input bg-surface-2" />
        <div className="h-24 animate-pulse rounded-input bg-surface-2" />
      </div>
    </>
  );
}

/** Router `pendingComponent` only (the router already delays it); components use the delayed one. */
export function LoadingState() {
  return (
    <div role="status" aria-live="polite" className="flex flex-col gap-3 p-4">
      <SkeletonBody />
    </div>
  );
}

/**
 * The loading skeleton after `delayMs`, so fast responses never flash it (DR-35). The status region
 * is mounted at once and empty, so the later text is announced.
 */
export function DelayedLoadingState({ delayMs = 300 }: { delayMs?: number }) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const id = setTimeout(() => {
      setShown(true);
    }, delayMs);
    return () => {
      clearTimeout(id);
    };
  }, [delayMs]);
  return (
    <div role="status" aria-live="polite" className="flex flex-col gap-3 p-4">
      {shown ? <SkeletonBody /> : null}
    </div>
  );
}

export function EmptyState({
  title,
  body,
  action,
}: {
  title: string;
  body: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-start gap-2 py-6">
      <h2 className="text-xl">{title}</h2>
      <p className="text-ink-muted">{body}</p>
      {action}
    </div>
  );
}

/** `body` replaces the generic "Não foi possível mostrar este ecrã." line when a screen has its own. */
export function ErrorState({ onRetry, body }: { onRetry: () => void; body?: string }) {
  const h1 = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    document.title = t('shell.pageTitle', { page: t('states.error.title') });
  }, []);
  useFocusOnNavigation(h1);
  return (
    <div role="alert" className="p-4">
      <NoticeBox tone="danger" className="flex-col !items-start p-4">
        <h1 ref={h1} tabIndex={-1} className="text-xl focus:outline-none">
          {t('states.error.title')}
        </h1>
        <p className="mt-1 text-ink">{body ?? t('states.error.body')}</p>
        <button
          type="button"
          onClick={onRetry}
          className="mt-3 min-h-11 min-w-11 rounded-input bg-primary px-4 text-on-primary"
        >
          {t('states.error.retry')}
        </button>
      </NoticeBox>
    </div>
  );
}

export function RouteError() {
  const router = useRouter();
  return (
    <ErrorState
      onRetry={() => {
        void router.invalidate();
      }}
    />
  );
}

export function OfflineBanner() {
  const online = useOnline();
  return (
    <div role="status" aria-live="polite" className="sticky top-0 z-30">
      {online ? null : (
        <NoticeBox
          tone="warning"
          data-offline-banner=""
          className="rounded-none pt-[env(safe-area-inset-top)] pl-[max(0.75rem,env(safe-area-inset-left))] pr-[max(0.75rem,env(safe-area-inset-right))]"
          icon={<WifiOff aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-warning" />}
        >
          <p>{t('states.offline')}</p>
        </NoticeBox>
      )}
    </div>
  );
}
