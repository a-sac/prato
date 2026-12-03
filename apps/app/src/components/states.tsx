import { useRouter } from '@tanstack/react-router';
import { WifiOff } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { t } from '@/i18n';
import { NoticeBox } from '@/components/notice';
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

/** `LoadingState` after `delayMs`, so fast responses never flash a skeleton (DR-35). */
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
  return shown ? <LoadingState /> : null;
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
    <div role="alert" className="p-4">
      <NoticeBox tone="danger" className="flex-col !items-start p-4">
        <h1 ref={h1} tabIndex={-1} className="text-xl focus:outline-none">
          {t('states.error.title')}
        </h1>
        <p className="mt-1 text-ink">{t('states.error.body')}</p>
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
    <div role="status" aria-live="polite">
      {online ? null : (
        <NoticeBox
          tone="warning"
          className="rounded-none"
          icon={<WifiOff aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-warning" />}
        >
          <p>{t('states.offline')}</p>
        </NoticeBox>
      )}
    </div>
  );
}
