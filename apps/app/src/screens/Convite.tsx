import { onlineManager, useQueryClient } from '@tanstack/react-query';
import { Link, getRouteApi, useRouter } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import { HOME } from '@/auth/continuation';
import { meQuery } from '@/auth/session';
import { Button } from '@/components/form';
import { Notice } from '@/components/notice';
import { acceptFailure } from '@/household/errors';
import { clearPendingInvite, pendingInvite, sessionTokenStorage } from '@/household/invite-token';
import { t } from '@/i18n';
import { Screen } from '@/shell/Screen';

const onboardingRoute = getRouteApi('/_onboarding');

type State = 'ready' | 'invalid' | 'already';

const linkClass = 'inline-flex min-h-11 items-center font-semibold text-primary underline';

/**
 * Aceitar convite (spec 012c, AC7–AC8, ADR-063). Nothing is sent on load: joining needs a tap.
 * The token is dropped on any 400, on "already in a household" and on success; it is kept on
 * offline, network or 5xx so the button works again.
 */
export function Convite() {
  const { me } = onboardingRoute.useRouteContext();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { auth, household } = router.options.context;
  const [state, setState] = useState<State>(() => {
    if (me.household) return 'already';
    return pendingInvite(sessionTokenStorage()) ? 'ready' : 'invalid';
  });
  const [retry, setRetry] = useState(false);
  const pendingRef = useRef(false);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    if (state !== 'ready') clearPendingInvite(sessionTokenStorage());
  }, [state]);

  function unlock() {
    pendingRef.current = false;
    setPending(false);
  }

  async function accept() {
    setRetry(false);
    const token = pendingInvite(sessionTokenStorage());
    if (!token) {
      setState('invalid');
      return;
    }
    if (!onlineManager.isOnline()) {
      setRetry(true);
      return;
    }
    pendingRef.current = true;
    setPending(true);
    const res = await household.acceptInvite(token);
    if (!res.ok) {
      unlock();
      const failure = acceptFailure(res.error);
      if (failure === 'retry') setRetry(true);
      else setState(failure);
      return;
    }
    clearPendingInvite(sessionTokenStorage());
    try {
      await queryClient.query({ ...meQuery(auth), staleTime: 0 });
      await router.navigate({ to: HOME, replace: true });
    } catch {
      // Joined, but `me` could not be refreshed: the household exists, so say so.
      unlock();
      setState('already');
    }
  }

  function onClick() {
    if (pendingRef.current) return;
    accept().catch(() => {
      unlock();
      setRetry(true);
    });
  }

  return (
    <Screen title={t('screens.household.accept.title')}>
      {state === 'ready' ? (
        <>
          <p>{t('screens.household.accept.intro')}</p>
          <p>{t('screens.household.accept.privacy')}</p>
        </>
      ) : null}
      <Notice tone="danger">
        {state === 'invalid' ? (
          <div className="flex flex-col items-start gap-1">
            <p>{t('screens.household.accept.invalid')}</p>
            <Link to="/casa/nova" className={linkClass}>
              {t('screens.household.accept.createHousehold')}
            </Link>
          </div>
        ) : retry ? (
          t('screens.household.accept.failed')
        ) : null}
      </Notice>
      <Notice tone="info">
        {state === 'already' ? (
          <div className="flex flex-col items-start gap-1">
            <p>{t('screens.household.accept.already')}</p>
            <Link to={HOME} className={linkClass}>
              {t('screens.household.accept.goToday')}
            </Link>
          </div>
        ) : null}
      </Notice>
      {state === 'ready' ? (
        <div className="mt-auto flex flex-col">
          <Button aria-disabled={pending || undefined} onClick={onClick}>
            {pending ? t('screens.household.accept.pending') : t('screens.household.accept.submit')}
          </Button>
        </div>
      ) : null}
    </Screen>
  );
}
