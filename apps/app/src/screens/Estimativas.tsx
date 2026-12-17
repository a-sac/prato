import { localIsoDate } from '@prato/domain';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useRouter } from '@tanstack/react-router';
import { ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { estimateKey, profileKey, targetsKey } from '@/body/api';
import type { ApiIssue } from '@/body/api';
import type { BodyProfile } from '@/body/api';
import { EstimateCard } from '@/body/EstimateCard';
import { ProfileForm } from '@/body/ProfileForm';
import { TargetsCard } from '@/body/TargetsCard';
import { Notice } from '@/components/notice';
import { DelayedLoadingState, ErrorState } from '@/components/states';
import { t } from '@/i18n';
import { useNowMs } from '@/lib/use-now';
import { useOnline } from '@/lib/use-online';
import { BackToEu } from '@/shell/BackToEu';
import { Screen } from '@/shell/Screen';

/**
 * Eu → Perfil para estimativas (spec 025b2): the estimate as labelled ranges, the dietitian-review
 * switch and the profile behind it. Only `/api/me/*` of the caller is read, so nothing about
 * another member can appear here.
 */
export function Estimativas() {
  const queryClient = useQueryClient();
  const { body: api } = useRouter().options.context;
  const online = useOnline();
  const nowMs = useNowMs();
  const profile = useQuery({
    queryKey: profileKey,
    queryFn: () => api.getProfile(),
    networkMode: 'always',
  });
  const estimate = useQuery({
    queryKey: estimateKey,
    queryFn: () => api.getEstimate(),
    networkMode: 'always',
  });
  const targets = useQuery({
    queryKey: targetsKey,
    queryFn: () => api.getTargets(),
    networkMode: 'always',
  });
  const [saving, setSaving] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [issues, setIssues] = useState<readonly ApiIssue[]>([]);
  const [notice, setNotice] = useState<'profile' | 'review' | null>(null);
  const [failed, setFailed] = useState(false);
  const today = localIsoDate(nowMs, 'Europe/Lisbon');

  async function save(p: BodyProfile) {
    if (!online || saving) return;
    setSaving(true);
    setIssues([]);
    setNotice(null);
    setFailed(false);
    const res = await api.saveProfile(p).catch(() => null);
    setSaving(false);
    if (res?.ok) {
      setNotice('profile');
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: profileKey }),
        queryClient.invalidateQueries({ queryKey: estimateKey }),
      ]);
    } else if (res && res.issues.length > 0) setIssues(res.issues);
    else setFailed(true);
  }

  async function review(confirmed: boolean) {
    if (!online || reviewing) return;
    setReviewing(true);
    setNotice(null);
    setFailed(false);
    const res = await api.setReview(confirmed).catch(() => null);
    if (res?.ok) setNotice('review');
    else setFailed(true);
    await queryClient.invalidateQueries({ queryKey: estimateKey });
    setReviewing(false);
  }

  if ((profile.isError && !profile.data) || (estimate.isError && !estimate.data)) {
    return (
      <>
        <BackToEu />
        <Screen title={t('screens.body.estimates.title')}>
          <ErrorState
            onRetry={() => {
              void profile.refetch();
              void estimate.refetch();
            }}
          />
        </Screen>
      </>
    );
  }

  return (
    <>
      <BackToEu />
      <Screen title={t('screens.body.estimates.title')}>
        <p className="mt-3">{t('screens.body.estimates.intro')}</p>
        <div role="status">
          {notice === 'profile'
            ? t('screens.body.estimates.form.saved')
            : notice === 'review'
              ? t('screens.body.estimates.card.reviewedStatus')
              : null}
        </div>
        <Notice tone="warning">{!online ? t('screens.body.errors.offline') : null}</Notice>
        <Notice tone="danger">{failed ? t('screens.body.errors.failed') : null}</Notice>
        {profile.data === undefined || !estimate.data ? (
          <DelayedLoadingState />
        ) : (
          <div className="mt-4 flex flex-col gap-6">
            <EstimateCard
              view={estimate.data}
              today={today}
              reviewPending={reviewing}
              onReview={(c) => {
                void review(c);
              }}
            />
            {targets.data ? <TargetsCard targets={targets.data} estimate={estimate.data} /> : null}
            <Notice tone="danger">
              {targets.isError && !targets.data ? t('screens.body.targets.failed') : null}
            </Notice>
            <Link
              to="/eu/medicoes"
              className="flex min-h-11 items-center gap-3 rounded-input border border-line bg-surface px-3 py-2 font-semibold"
            >
              <span className="min-w-0 flex-1">{t('screens.body.estimates.measureLink')}</span>
              <ChevronRight aria-hidden="true" className="size-5 shrink-0 text-ink-muted" />
            </Link>
            <ProfileForm
              profile={profile.data}
              today={today}
              saving={saving}
              serverIssues={issues}
              onSubmit={(p) => {
                void save(p);
              }}
            />
          </div>
        )}
      </Screen>
    </>
  );
}
