import { Link } from '@tanstack/react-router';
import { ChevronRight, Repeat } from 'lucide-react';
import { EmptyState } from '@/components/states';
import { t } from '@/i18n';
import { Screen } from '@/shell/Screen';

export function Compras() {
  return (
    <Screen title={t('nav.shopping')}>
      <EmptyState title={t('screens.shopping.emptyTitle')} body={t('screens.shopping.emptyBody')} />
      <Link
        to="/compras/recorrentes"
        className="flex min-h-11 items-center gap-3 rounded-input border border-line bg-surface px-3 py-2 font-semibold"
      >
        <Repeat aria-hidden="true" className="size-5 shrink-0 text-ink-muted" />
        <span className="flex-1">{t('screens.shopping.recurring.link')}</span>
        <ChevronRight aria-hidden="true" className="size-5 shrink-0 text-ink-muted" />
      </Link>
    </Screen>
  );
}
