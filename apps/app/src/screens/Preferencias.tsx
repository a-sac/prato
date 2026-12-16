import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useEffect } from 'react';
import { meKey } from '@/auth/session';
import { DelayedLoadingState, ErrorState } from '@/components/states';
import { t } from '@/i18n';
import { PrefsLoadError } from '@/prefs/api';
import { AvoidSection } from '@/prefs/AvoidSection';
import { prefsQuery } from '@/prefs/query';
import { SlotsSection } from '@/prefs/SlotsSection';
import { BackToEu } from '@/shell/BackToEu';
import { Screen } from '@/shell/Screen';

/**
 * Eu → Preferências alimentares (spec 028): the caller's own food preferences, `self` (ADR-110).
 * Reads only `GET /api/me/food-prefs` (no person id, no other member's data); every change saves
 * at once through the ops route. 028d: "Prefiro evitar" and "Pequeno-almoço e lanches"; 028c adds
 * Alergias, Intolerâncias and excluded products above them.
 */
export function Preferencias() {
  const { prefs: api } = useRouter().options.context;
  const queryClient = useQueryClient();
  const q = useQuery(prefsQuery(api));

  const unauthorised = q.error instanceof PrefsLoadError && q.error.status === 401;
  useEffect(() => {
    if (unauthorised) void queryClient.invalidateQueries({ queryKey: meKey });
  }, [unauthorised, queryClient]);

  if (q.isError && !q.data) {
    return (
      <>
        <BackToEu />
        <ErrorState
          body={t('screens.prefs.status.loadFailed')}
          onRetry={() => {
            void q.refetch();
          }}
        />
      </>
    );
  }

  return (
    <>
      <BackToEu />
      <Screen title={t('screens.prefs.title')}>
        {q.data ? (
          <div className="mt-4 flex flex-col gap-8">
            <div className="flex flex-col gap-2">
              <p>{t('screens.prefs.intro')}</p>
              <p>{t('screens.prefs.allergiesLater')}</p>
            </div>
            <AvoidSection stored={q.data} />
            <SlotsSection stored={q.data} />
          </div>
        ) : (
          <DelayedLoadingState />
        )}
      </Screen>
    </>
  );
}
