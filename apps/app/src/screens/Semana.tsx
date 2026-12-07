import { Link } from '@tanstack/react-router';
import { EmptyState } from '@/components/states';
import { t } from '@/i18n';
import { Screen } from '@/shell/Screen';

export function Semana() {
  return (
    <Screen title={t('nav.week')}>
      <Link
        to="/receitas"
        className="-ml-2 inline-flex min-h-11 min-w-11 items-center px-2 font-semibold text-primary underline"
      >
        {t('screens.recipes.weekLink')}
      </Link>
      <EmptyState title={t('screens.week.emptyTitle')} body={t('screens.week.emptyBody')} />
    </Screen>
  );
}
