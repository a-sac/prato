/**
 * Feedback notices. Tone = meaning of the message, never a judgement of food or diet (docs/safety.md).
 * Never colour alone: every notice has an icon (aria-hidden), text and a left border.
 */
import { CircleAlert, CircleCheck, Info, TriangleAlert } from 'lucide-react';
import type { ComponentType, ReactNode } from 'react';
import { cn } from '@/lib/utils';

export type NoticeTone = 'danger' | 'warning' | 'success' | 'info';

const TONES: Record<
  NoticeTone,
  { box: string; icon: string; Icon: ComponentType<{ className?: string; 'aria-hidden'?: 'true' }> }
> = {
  danger: { box: 'border-danger bg-danger-soft', icon: 'text-danger', Icon: CircleAlert },
  warning: { box: 'border-warning bg-warning-soft', icon: 'text-warning', Icon: TriangleAlert },
  success: { box: 'border-success bg-success-soft', icon: 'text-success', Icon: CircleCheck },
  info: { box: 'border-info bg-info-soft', icon: 'text-info', Icon: Info },
};

/** The visual notice only (no live-region semantics); use inside an existing live region. */
export function NoticeBox({
  tone,
  icon,
  children,
  className,
  ...rest
}: {
  tone: NoticeTone;
  'data-offline-banner'?: string;
  /** Override the default tone icon (e.g. a WifiOff for offline). */
  icon?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  const { box, icon: iconClass, Icon } = TONES[tone];
  return (
    <div
      data-tone={tone}
      {...rest}
      className={cn(
        'flex min-h-11 items-start gap-2 rounded-input border-l-4 px-3 py-2.5 text-ink',
        box,
        className,
      )}
    >
      {icon ?? <Icon aria-hidden="true" className={cn('mt-0.5 size-5 shrink-0', iconClass)} />}
      <div className="min-w-0 flex-1 break-words">{children}</div>
    </div>
  );
}

/**
 * Persistent live region: always mounted, only its content changes (so screen readers announce it).
 * Danger uses `role="alert"`; the other tones use `role="status"`.
 */
export function Notice({
  tone,
  children,
  className,
}: {
  tone: NoticeTone;
  /** Falsy children render an empty (but mounted) region. */
  children?: ReactNode;
  className?: string;
}) {
  return (
    <div role={tone === 'danger' ? 'alert' : 'status'}>
      {children ? (
        <NoticeBox tone={tone} {...(className ? { className } : {})}>
          {children}
        </NoticeBox>
      ) : null}
    </div>
  );
}
