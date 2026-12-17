import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useEffect } from 'react';
import { meKey } from '@/auth/session';
import { DelayedLoadingState, ErrorState } from '@/components/states';
import { ContextLoadError } from '@/context/api';
import { CookingSection } from '@/context/CookingSection';
import { EventsSection } from '@/context/EventsSection';
import { EquipmentSection } from '@/context/EquipmentSection';
import { ModesSection } from '@/context/ModesSection';
import { NoveltySection } from '@/context/NoveltySection';
import { PatternSection } from '@/context/PatternSection';
import { householdContextQuery } from '@/context/query';
import { WeekSection } from '@/context/WeekSection';
import { RhythmSection } from '@/context/RhythmSection';
import { SickSection } from '@/context/SickSection';
import { householdQuery } from '@/household/query';
import { t } from '@/i18n';
import { HouseholdLoadError } from '@/household/api';
import { BackToEu } from '@/shell/BackToEu';
import { Screen } from '@/shell/Screen';

/**
 * Eu → Rotina da casa (spec 029c): the household's equipment and usual attendance. Shared
 * logistics (ADR-016): `GET /api/household/context` (the parser never reads `week.own`) and
 * `GET /api/household` for names; the caller's private "Só para ti" reads only
 * `GET /api/me/context` (029g). Every change saves at once.
 */
export function Rotina() {
  const { context: contextApi, household } = useRouter().options.context;
  const queryClient = useQueryClient();
  const ctx = useQuery(householdContextQuery(contextApi));
  const names = useQuery(householdQuery(household));

  const unauthorised = [ctx.error, names.error].some(
    (e) => (e instanceof ContextLoadError || e instanceof HouseholdLoadError) && e.status === 401,
  );
  useEffect(() => {
    if (unauthorised) void queryClient.invalidateQueries({ queryKey: meKey });
  }, [unauthorised, queryClient]);

  if ((ctx.isError && !ctx.data) || (names.isError && !names.data)) {
    return (
      <>
        <BackToEu />
        <ErrorState
          onRetry={() => {
            void ctx.refetch();
            void names.refetch();
          }}
        />
      </>
    );
  }

  return (
    <>
      <BackToEu />
      <Screen title={t('screens.routine.title')}>
        {ctx.data && names.data ? (
          <div className="mt-4 flex flex-col gap-8">
            <p>{t('screens.routine.intro')}</p>
            <WeekSection stored={ctx.data} members={names.data.members} />
            <SickSection stored={ctx.data} members={names.data.members} />
            <ModesSection stored={ctx.data} />
            <EventsSection stored={ctx.data} members={names.data.members} />
            <EquipmentSection stored={ctx.data} />
            <RhythmSection stored={ctx.data} />
            <CookingSection stored={ctx.data} members={names.data.members} />
            <PatternSection stored={ctx.data} members={names.data.members} />
            <NoveltySection stored={ctx.data} />
          </div>
        ) : (
          <DelayedLoadingState />
        )}
      </Screen>
    </>
  );
}
