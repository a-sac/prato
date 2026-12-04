import { HOUSEHOLD_MAX_MEMBERS, can } from '@prato/domain';
import { useQuery } from '@tanstack/react-query';
import { Link, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { ChevronLeft } from 'lucide-react';
import { DelayedLoadingState, ErrorState } from '@/components/states';
import { InvitePanel } from '@/household/InvitePanel';
import { MemberList } from '@/household/MemberList';
import { RenameForm } from '@/household/RenameForm';
import { SharingSection } from '@/household/SharingSection';
import { householdQuery } from '@/household/query';
import { Notice } from '@/components/notice';
import { t } from '@/i18n';
import type { MessageKey } from '@/i18n';
import { Screen } from '@/shell/Screen';

function BackToEu() {
  return (
    <Link
      to="/eu"
      className="-ml-2 inline-flex min-h-11 min-w-11 items-center gap-1 px-2 font-semibold text-primary"
    >
      <ChevronLeft aria-hidden="true" className="size-5" />
      {t('screens.household.home.back')}
    </Link>
  );
}

/**
 * Eu → Casa (spec 012e AC9–AC15). The caller's role comes from the fresh `GET /api/household`
 * (their own member row), not from a cached `me`: a partner's DOM never has the invite panel or
 * the rename field (not hidden: absent). "O que partilho" (012f) shows only the caller's own switches,
 * seeded from their own row; no own row means no switches (fail closed).
 */
export function Casa() {
  const { household } = useRouter().options.context;
  const query = useQuery(householdQuery(household));
  // Lives here, not in the panels: the refetch that follows HOUSEHOLD_FULL / FORBIDDEN_ROLE removes
  // them, and the message must outlive that.
  const [outcome, setOutcome] = useState<MessageKey | null>(null);

  if (query.isError && !query.data) {
    return (
      <>
        <BackToEu />
        <ErrorState
          onRetry={() => {
            void query.refetch();
          }}
        />
      </>
    );
  }

  const view = query.data;
  const self = view?.members.find((m) => m.isSelf);
  // Fail closed: no own row means no owner actions.
  const role = self?.role ?? 'partner';
  const canInvite = !!view && can(role, 'invite') && view.members.length < HOUSEHOLD_MAX_MEMBERS;
  const canRename = !!view && can(role, 'renameHousehold');

  return (
    <>
      <BackToEu />
      <Screen title={t('screens.household.home.title')}>
        {view ? (
          <div className="mt-4 flex flex-col gap-8">
            <section aria-labelledby="casa-nome" className="flex flex-col gap-3">
              <h2 id="casa-nome" className="text-xl [overflow-wrap:anywhere]">
                {view.household.name ?? t('screens.household.home.unnamed')}
              </h2>
              <MemberList members={view.members} />
              {canRename ? <RenameForm name={view.household.name} onError={setOutcome} /> : null}
            </section>
            <Notice tone="danger">{outcome ? t(outcome) : null}</Notice>
            {canInvite ? <InvitePanel invite={view.invite} onError={setOutcome} /> : null}
            {self ? <SharingSection sharing={self.sharing} /> : null}
          </div>
        ) : (
          <DelayedLoadingState />
        )}
      </Screen>
    </>
  );
}
