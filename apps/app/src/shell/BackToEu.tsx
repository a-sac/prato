import { Link } from '@tanstack/react-router';
import { ChevronLeft } from 'lucide-react';
import { t } from '@/i18n';

/** 44 px back link from an Eu sub-screen. */
export function BackToEu() {
  return (
    <Link
      to="/eu"
      activeOptions={{ exact: true }}
      className="-ml-2 inline-flex min-h-11 min-w-11 items-center gap-1 px-2 font-semibold text-primary"
    >
      <ChevronLeft aria-hidden="true" className="size-5" />
      {t('screens.household.home.back')}
    </Link>
  );
}
