import { useRouter } from '@tanstack/react-router';
import { WifiOff } from 'lucide-react';
import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { t } from '@/i18n';
import { useOnline } from '@/lib/use-online';
import { useFocusOnNavigation } from '@/shell/navigated';

export function LoadingState() {
  return (
    <div role="status" aria-live="polite" className="flex flex-col gap-3 p-4">
      <p className="text-ink-muted">{t('states.loading')}</p>
      <div aria-hidden="true" className="flex flex-col gap-3">
        <div className="h-6 w-2/3 animate-pulse rounded-input bg-surface-2" />
        <div className="h-24 animate-pulse rounded-input bg-surface-2" />
        <div className="h-24 animate-pulse rounded-input bg-surface-2" />
      </div>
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

export function ErrorState({ onRetry }: { onRetry: () => void }) {
  const h1 = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    document.title = t('shell.pageTitle', { page: t('states.error.title') });
  }, []);
  useFocusOnNavigation(h1);
  return (
    <div role="alert" className="flex flex-col items-start gap-2 p-4">
      <h1 ref={h1} tabIndex={-1} className="text-xl focus:outline-none">
        {t('states.error.title')}
      </h1>
      <p className="text-ink-muted">{t('states.error.body')}</p>
      <button
        type="button"
        onClick={onRetry}
        className="min-h-11 min-w-11 rounded-input bg-primary px-4 text-on-primary"
      >
        {t('states.error.retry')}
      </button>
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
    <div role="status" aria-live="polite">
      {online ? null : (
        <div className="flex items-center gap-2 border-b border-line bg-surface-2 px-4 py-2 text-ink">
          <WifiOff aria-hidden="true" className="size-5 shrink-0" />
          <p>{t('states.offline')}</p>
        </div>
      )}
    </div>
  );
}
