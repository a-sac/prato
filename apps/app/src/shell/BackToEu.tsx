import { t } from '@/i18n';
import { BackLink } from './BackLink';

/** 44 px back link from an Eu sub-screen. */
export function BackToEu() {
  return <BackLink to="/eu" label={t('screens.household.home.back')} />;
}
