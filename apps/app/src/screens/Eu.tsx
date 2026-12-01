import { useQueryClient } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useRef, useState } from 'react';
import { ENTRAR, markSignedOut } from '@/auth/continuation';
import { Button } from '@/components/form';
import { t } from '@/i18n';
import { Screen } from '@/shell/Screen';

const appRoute = getRouteApi('/_app');

/**
 * Eu (spec 011d, AC6–AC7): the caller's own account and sign-out. Only `me` from the `_app`
 * context is read, so nothing about another member can appear here.
 */
export function Eu() {
  const { me } = appRoute.useRouteContext();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { auth } = router.options.context;
  const pendingRef = useRef(false);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);

  async function signOut() {
    pendingRef.current = true;
    setPending(true);
    setFailed(false);
    const res = await auth.signOut();
    if (!res.ok) {
      // The HttpOnly cookie cannot be cleared here: never fake a local sign-out.
      pendingRef.current = false;
      setPending(false);
      setFailed(true);
      return;
    }
    // The next person on this phone must never see this person's cached data.
    markSignedOut();
    queryClient.clear();
    router.clearCache();
    await router.navigate({ to: ENTRAR, search: {}, replace: true });
    // The guard's `me` refetch can race the clear and add `?next=…`: the final URL is exactly
    // Entrar, so the next person never lands on this person's last screen.
    if (router.state.location.href !== ENTRAR) {
      await router.navigate({ to: ENTRAR, search: {}, replace: true });
    }
  }

  function onClick() {
    if (pendingRef.current) return;
    signOut().catch(() => {
      pendingRef.current = false;
      setPending(false);
      setFailed(true);
    });
  }

  return (
    <Screen title={t('nav.me')}>
      <section aria-labelledby="conta" className="mt-6 flex flex-col gap-3">
        <h2 id="conta" className="text-xl">
          {t('screens.me.account.title')}
        </h2>
        <p className="[overflow-wrap:anywhere]">
          {t('screens.me.account.signedInAs', { name: me.name })}
        </p>
        <p className="break-all text-ink-muted">{me.email}</p>
        <div role="alert" className="min-h-6 text-ink">
          {failed ? <p>{t('screens.me.account.signOutFailed')}</p> : null}
        </div>
        <Button
          aria-disabled={pending || undefined}
          onClick={onClick}
          className="self-start border border-line bg-surface font-semibold text-ink"
        >
          {pending ? t('screens.me.account.signingOut') : t('screens.me.account.signOut')}
        </Button>
      </section>
    </Screen>
  );
}
