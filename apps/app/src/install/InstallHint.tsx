import { Download, Smartphone } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { t } from '@/i18n';
import { type InstallStore, useInstallHint } from './install-hint';

/** Moves focus to the page heading when the control that held it goes away. */
function focusHeading() {
  document.querySelector<HTMLElement>('h1')?.focus();
}

export function InstallCard({ store }: { store?: InstallStore }) {
  const { mode, showCard, dismiss, install } = useInstallHint(store);
  const titleId = useId();
  const wasShown = useRef(showCard);
  useEffect(() => {
    if (wasShown.current && !showCard) focusHeading();
    wasShown.current = showCard;
  }, [showCard]);
  if (!showCard) return null;
  return (
    <section
      aria-labelledby={titleId}
      className="mt-4 flex flex-col gap-3 rounded-card border border-line border-l-4 border-l-info bg-info-soft p-4 text-ink"
    >
      <div className="flex items-start gap-3">
        <Smartphone aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-info" />
        <div className="min-w-0 flex-1">
          <h2 id={titleId} className="text-lg">
            {t('install.cardTitle')}
          </h2>
          <p className="mt-1">{mode === 'ios' ? t('install.iosSteps') : t('install.cardBody')}</p>
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        {mode === 'prompt' ? (
          <button
            type="button"
            onClick={() => void install()}
            className="min-h-11 min-w-11 rounded-input bg-primary px-4 font-semibold text-on-primary"
          >
            {t('install.install')}
          </button>
        ) : null}
        <button
          type="button"
          onClick={dismiss}
          className="min-h-11 min-w-11 rounded-input border border-line bg-surface px-4 font-semibold text-ink"
        >
          {t('pwa.later')}
        </button>
      </div>
    </section>
  );
}

/** A `li` for the Eu list: a permanent row while an install path exists. */
export function InstallRow({ store }: { store?: InstallStore }) {
  const { mode, showRow, install } = useInstallHint(store);
  const [open, setOpen] = useState(false);
  const stepsId = useId();
  if (!showRow) return null;
  if (mode === 'menu') {
    return (
      <li className="mt-2 flex min-h-11 items-center gap-3 rounded-input border border-line bg-surface px-3 py-2">
        <Download aria-hidden="true" className="size-5 shrink-0 text-ink-muted" />
        <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
          <span className="block font-semibold">{t('install.row')}</span>
          <span className="block">{t('install.menuHint')}</span>
        </span>
      </li>
    );
  }
  return (
    <li className="mt-2">
      <button
        type="button"
        aria-expanded={mode === 'ios' ? open : undefined}
        aria-controls={mode === 'ios' ? stepsId : undefined}
        onClick={() => {
          if (mode === 'prompt') void install().then(focusHeading);
          else setOpen((o) => !o);
        }}
        className="flex min-h-11 w-full items-center gap-3 rounded-input border border-line bg-surface px-3 py-2 text-left font-semibold"
      >
        <Download aria-hidden="true" className="size-5 shrink-0 text-ink-muted" />
        <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{t('install.row')}</span>
      </button>
      {mode === 'ios' && open ? (
        <p id={stepsId} className="mt-2 px-3">
          {t('install.iosSteps')}
        </p>
      ) : null}
    </li>
  );
}
