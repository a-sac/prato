import { EmptyState } from '@/components/states';
import { t } from '@/i18n';
import { Screen } from '@/shell/Screen';

export function Semana() {
  return (
    <Screen title={t('nav.week')}>
      <EmptyState title={t('screens.week.emptyTitle')} body={t('screens.week.emptyBody')} />
    </Screen>
  );
}
