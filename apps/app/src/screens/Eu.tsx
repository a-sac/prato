import { EmptyState } from '@/components/states';
import { t } from '@/i18n';
import { Screen } from '@/shell/Screen';

export function Eu() {
  return (
    <Screen title={t('nav.me')}>
      <EmptyState title={t('screens.me.emptyTitle')} body={t('screens.me.emptyBody')} />
    </Screen>
  );
}
