import { EmptyState } from '@/components/states';
import { t } from '@/i18n';
import { InstallCard } from '@/install/InstallHint';
import { Screen } from '@/shell/Screen';

export function Hoje() {
  return (
    <Screen title={t('nav.today')}>
      <InstallCard />
      <EmptyState title={t('screens.today.emptyTitle')} body={t('screens.today.emptyBody')} />
    </Screen>
  );
}
