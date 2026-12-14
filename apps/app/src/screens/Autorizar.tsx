import { onlineManager, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useRouter, useRouterState } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import { NetworkError } from '@/auth/api';
import type { ConsentInfo, Me } from '@/auth/api';
import { ENTRAR, HOME, hasSignedOAuthQuery, markSignedOut } from '@/auth/continuation';
import { meKey, meQuery } from '@/auth/session';
import { Button } from '@/components/form';
import { Notice, NoticeBox } from '@/components/notice';
import { ErrorState, DelayedLoadingState } from '@/components/states';
import { t } from '@/i18n';
import type { MessageKey } from '@/i18n';
import { leavePage } from '@/lib/location';
import { Screen } from '@/shell/Screen';
import { endListSync } from '@/shopping/sync';

/**
 * Autorizar (spec 013a): the OAuth consent screen. It renders only what the server verified for
 * the signed query in the URL (`/api/oauth/consent-info`) and the signed-in person's own name, so a
 * shared phone never connects the wrong account silently. Permitir/Recusar re-check the session,
 * then call Better Auth's consent endpoint with exactly the verified query and follow the returned
 * URL with a `location` assignment. A request without a signed query (Better Auth's
 * `/autorizar?error=<code>`) shows the unavailable state for `temporarily_unavailable` and the
 * invalid state for anything else; `error_description` is never shown.
 */
export function Autorizar() {
  const searchStr = useRouterState({ select: (s) => s.location.searchStr });
  const query = searchStr.startsWith('?') ? searchStr.slice(1) : searchStr;
  if (!hasSignedOAuthQuery(query)) {
    const error = new URLSearchParams(query).get('error');
    return error === 'temporarily_unavailable' ? <Unavailable /> : <InvalidRequest />;
  }
  return <ConsentRequest query={query} />;
}

/** DR-33: never a dead end. */
function GoToApp() {
  return (
    <Link
      to={HOME}
      className="inline-flex min-h-11 items-center self-start font-semibold text-primary underline"
    >
      {t('oauth.goToApp')}
    </Link>
  );
}

function InvalidRequest() {
  return (
    <Screen title={t('oauth.invalid.title')} focusOnMount>
      <NoticeBox tone="danger">
        <p>{t('oauth.invalid.body')}</p>
      </NoticeBox>
      <GoToApp />
    </Screen>
  );
}

function Unavailable() {
  return (
    <Screen title={t('oauth.unavailable.title')} focusOnMount>
      <NoticeBox tone="warning">
        <p>{t('oauth.unavailable.body')}</p>
      </NoticeBox>
      <GoToApp />
    </Screen>
  );
}

/** Entrar continues the same signed request after sign-in. */
function entrarHref(query: string): string {
  return `${ENTRAR}?${query}`;
}

function ConsentRequest({ query }: { query: string }) {
  const router = useRouter();
  const { auth } = router.options.context;
  const [invalid, setInvalid] = useState(false);
  const info = useQuery({
    queryKey: ['oauth', 'consent-info', query],
    queryFn: () => auth.consentInfo(query),
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
  });
  const me = useQuery(meQuery(auth));
  const signedOut = info.data?.kind === 'signedOut' || me.data === null;

  useEffect(() => {
    // The session ended between authorize and this screen: Entrar continues the same request.
    if (signedOut) void router.navigate({ href: entrarHref(query), replace: true });
  }, [signedOut, query, router]);

  if (info.isPending || me.isPending || signedOut) return <DelayedLoadingState />;
  // A failed focus refetch of `me` keeps its data: only a missing person is an error here.
  const person = me.data;
  if (info.isError || !person) {
    return (
      <ErrorState
        onRetry={() => {
          if (info.isError) void info.refetch();
          if (me.isError) void me.refetch();
        }}
      />
    );
  }
  const result = info.data;
  if (invalid || result.kind !== 'ok') return <InvalidRequest />;
  return (
    <ConsentForm
      info={result.info}
      me={person}
      query={query}
      onInvalid={() => {
        setInvalid(true);
      }}
    />
  );
}

const CLIENT_LABEL: Record<ConsentInfo['client'], MessageKey> = {
  claude: 'oauth.client.claude',
  claudeLocal: 'oauth.client.claudeLocal',
  unverified: 'oauth.client.unverified',
};

function ConsentForm({
  info,
  me,
  query,
  onInvalid,
}: {
  info: ConsentInfo;
  /** The person shown on screen; consent is only sent while the session is still theirs. */
  me: Me;
  /** Exactly the query consent-info verified. */
  query: string;
  onInvalid: () => void;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { auth } = router.options.context;
  const pendingRef = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<MessageKey | null>(null);

  function lock() {
    pendingRef.current = true;
    setPending(true);
    setError(null);
  }

  function unlock(key: MessageKey | null = null) {
    pendingRef.current = false;
    setPending(false);
    setError(key);
  }

  async function toEntrar() {
    await router.navigate({ href: entrarHref(query), replace: true });
  }

  async function respond(accept: boolean) {
    if (pendingRef.current) return;
    if (!onlineManager.isOnline()) {
      setError('oauth.errors.offline');
      return;
    }
    lock();
    // Shared phone: the session may have changed (another person signed in) since this screen
    // rendered. Consent is only sent for the person whose name is on screen.
    const shownUserId = me.userId;
    let current: Me | null;
    try {
      current = await auth.getMe();
    } catch (e) {
      unlock(e instanceof NetworkError ? 'oauth.errors.offline' : 'oauth.errors.generic');
      return;
    }
    if (!current) {
      await toEntrar();
      return;
    }
    if (current.userId !== shownUserId) {
      queryClient.setQueryData(meKey, current);
      unlock('oauth.accountChanged');
      return;
    }
    const res = await auth.consent(accept, query, shownUserId);
    if (res.ok && res.redirect) {
      // Stays locked: the page is leaving for the client's callback.
      leavePage(res.redirect);
      return;
    }
    const e = res.ok ? { status: 0 } : res.error;
    if (e !== 'network' && e.status === 401) {
      // The session ended: sign in again and continue the same request.
      await toEntrar();
      return;
    }
    if (e !== 'network' && e.status === 409) {
      // The server saw another person's session: show who it is now, send no consent.
      try {
        const now = await auth.getMe();
        if (!now) {
          await toEntrar();
          return;
        }
        queryClient.setQueryData(meKey, now);
        unlock('oauth.accountChanged');
      } catch {
        unlock('oauth.errors.generic');
      }
      return;
    }
    if (e !== 'network' && e.status === 400) {
      unlock();
      onInvalid();
      return;
    }
    if (e === 'network') unlock('oauth.errors.offline');
    else if (e.status === 429) unlock('oauth.errors.rateLimited');
    else unlock('oauth.errors.generic');
  }

  async function switchAccount() {
    if (pendingRef.current) return;
    lock();
    const res = await auth.signOut();
    if (!res.ok) {
      // The HttpOnly cookie cannot be cleared here: never fake a local sign-out.
      unlock(res.error === 'network' ? 'oauth.errors.offline' : 'screens.me.account.signOutFailed');
      return;
    }
    // The next person on this phone must never see this person's cached data.
    markSignedOut();
    endListSync(queryClient);
    queryClient.clear();
    router.clearCache();
    await router.options.context.offline.wipeWithin(1000);
    await toEntrar();
  }

  function guard(run: () => Promise<void>) {
    run().catch(() => {
      unlock('oauth.errors.generic');
    });
  }

  const host = t(CLIENT_LABEL[info.client]);
  const [before, after] = t('oauth.requestFrom', { host: '\u0000' }).split('\u0000');

  return (
    <Screen title={t('oauth.title')} focusOnMount>
      <div className="flex flex-col gap-1 [overflow-wrap:anywhere]">
        <p>
          {before}
          <strong className="font-semibold">{host}</strong>
          {after}
        </p>
        <p className="text-ink-muted">{t('oauth.redirectTo', { host: info.redirectHost })}</p>
      </div>
      <div className="flex flex-wrap items-center gap-x-3">
        <p className="[overflow-wrap:anywhere]">{t('oauth.signedInAs', { name: me.name })}</p>
        <Button
          aria-disabled={pending || undefined}
          onClick={() => {
            guard(switchAccount);
          }}
          className="bg-transparent px-0 text-primary underline"
        >
          {t('oauth.notYou')}
        </Button>
      </div>
      <p>{t('oauth.access')}</p>
      <p>{t('oauth.privacy')}</p>
      <NoticeBox tone="warning">
        <p>{t('oauth.onlyYou')}</p>
        {info.loopback ? <p className="mt-1">{t('oauth.loopback')}</p> : null}
      </NoticeBox>
      <Notice tone="danger">{error ? t(error) : null}</Notice>
      <div className="flex flex-col gap-3">
        <Button
          aria-disabled={pending || undefined}
          onClick={() => {
            guard(() => respond(true));
          }}
        >
          {t('oauth.allow')}
        </Button>
        <Button
          aria-disabled={pending || undefined}
          onClick={() => {
            guard(() => respond(false));
          }}
          className="border border-line bg-surface text-ink"
        >
          {t('oauth.deny')}
        </Button>
      </div>
      <p role="status" aria-live="polite" className="text-ink-muted">
        {pending ? t('oauth.pending') : ''}
      </p>
      <p className="text-sm text-ink-muted">{t('oauth.footnote')}</p>
    </Screen>
  );
}
