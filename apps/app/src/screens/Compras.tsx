import { EmptyState } from '@/components/states';
import { t } from '@/i18n';
import { Screen } from '@/shell/Screen';

export function Compras() {
  return (
    <Screen title={t('nav.shopping')}>
      <EmptyState title={t('screens.shopping.emptyTitle')} body={t('screens.shopping.emptyBody')} />
    </Screen>
  );
}
