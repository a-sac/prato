import { Info } from 'lucide-react';
import { t } from '@/i18n';

interface UpdateBannerProps {
  visible: boolean;
  onUpdate: () => void;
  onLater: () => void;
}

const button =
  'min-h-11 min-w-11 rounded-input px-4 font-medium focus-visible:outline-2 focus-visible:outline-primary';

/** Non-modal update prompt. The persistent `role="status"` region announces it politely. */
export function UpdateBanner({ visible, onUpdate, onLater }: UpdateBannerProps) {
  return (
    <div role="status" aria-live="polite">
      {visible ? (
        <div
          className="fixed inset-x-2 z-40 flex flex-wrap items-center gap-2 rounded-card border border-line border-l-4 border-l-info bg-info-soft px-4 py-3 text-ink shadow-lg"
          style={{ bottom: 'calc(env(safe-area-inset-bottom) + var(--prato-nav-h, 0px) + 8px)' }}
        >
          <Info aria-hidden="true" className="size-5 shrink-0 text-info" />
          <p className="min-w-0 flex-1 basis-48">{t('pwa.updateAvailable')}</p>
          <button
            type="button"
            onClick={onLater}
            className={`${button} border border-line bg-surface text-ink`}
          >
            {t('pwa.later')}
          </button>
          <button
            type="button"
            onClick={onUpdate}
            className={`${button} bg-primary text-on-primary`}
          >
            {t('pwa.update')}
          </button>
        </div>
      ) : null}
    </div>
  );
}
