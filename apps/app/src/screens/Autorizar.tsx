import { onlineManager, useQuery } from '@tanstack/react-query';
import { useRouter, useRouterState } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import type { ConsentInfo } from '@/auth/api';
import { ENTRAR, hasSignedOAuthQuery } from '@/auth/continuation';
import { Button } from '@/components/form';
import { Notice, NoticeBox } from '@/components/notice';
import { ErrorState, LoadingState } from '@/components/states';
import { t } from '@/i18n';
import type { MessageKey } from '@/i18n';
import { leavePage } from '@/lib/location';
import { Screen } from '@/shell/Screen';

/**
 * Autorizar (spec 013a): the OAuth consent screen. It renders only what the server verified for
 * the signed query in the URL (`/api/oauth/consent-info`). Permitir/Recusar call Better Auth's
 * consent endpoint (the signed query travels in the body) and then follow the returned URL with a
 * `location` assignment. Any request without a signed query, including Better Auth's
 * `/autorizar?error=<code>`, shows the invalid state (never the raw error text).
 */
export function Autorizar() {
  const searchStr = useRouterState({ select: (s) => s.location.searchStr });
  const query = searchStr.startsWith('?') ? searchStr.slice(1) : searchStr;
  if (!hasSignedOAuthQuery(query)) return <InvalidRequest />;
  return <ConsentRequest query={query} />;
}

function InvalidRequest() {
  return (
    <Screen title={t('oauth.invalid.title')} focusOnMount>
      <NoticeBox tone="danger">
        <p>{t('oauth.invalid.body')}</p>
      </NoticeBox>
    </Screen>
  );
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
  const signedOut = info.data?.kind === 'signedOut';

  useEffect(() => {
    // The session ended between authorize and this screen: Entrar continues the same request.
    if (signedOut) void router.navigate({ href: `${ENTRAR}?${query}`, replace: true });
  }, [signedOut, query, router]);

  if (info.isPending || signedOut) return <LoadingState />;
  if (info.isError) {
    return (
      <ErrorState
        onRetry={() => {
          void info.refetch();
        }}
      />
    );
  }
  const result = info.data;
  if (invalid || result.kind !== 'ok') return <InvalidRequest />;
  return (
    <ConsentForm
      info={result.info}
      onInvalid={() => {
        setInvalid(true);
      }}
    />
  );
}

function ConsentForm({ info, onInvalid }: { info: ConsentInfo; onInvalid: () => void }) {
  const router = useRouter();
  const { auth } = router.options.context;
  const pendingRef = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<MessageKey | null>(null);

  async function respond(accept: boolean) {
    if (pendingRef.current) return;
    if (!onlineManager.isOnline()) {
      setError('oauth.errors.offline');
      return;
    }
    pendingRef.current = true;
    setPending(true);
    setError(null);
    const res = await auth.consent(accept);
    if (res.ok && res.redirect) {
      // Stays locked: the page is leaving for the client's callback.
      leavePage(res.redirect);
      return;
    }
    pendingRef.current = false;
    setPending(false);
    const e = res.ok ? { status: 0 } : res.error;
    if (e === 'network') setError('oauth.errors.offline');
    else if (e.status === 400 || e.status === 401) onInvalid();
    else if (e.status === 429) setError('oauth.errors.rateLimited');
    else setError('oauth.errors.generic');
  }

  function onClick(accept: boolean) {
    respond(accept).catch(() => {
      pendingRef.current = false;
      setPending(false);
      setError('oauth.errors.generic');
    });
  }

  const host = info.client.known ? t('oauth.knownClient') : info.client.host;
  const [before, after] = t('oauth.requestFrom', { host: '\u0000' }).split('\u0000');

  return (
    <Screen title={t('oauth.title')} focusOnMount>
      <div className="flex flex-col gap-1 [overflow-wrap:anywhere]">
        <p>
          {before}
          <strong className="font-semibold">{host}</strong>
          {after}
        </p>
        {!info.client.known && info.client.name ? (
          <p className="text-ink-muted">{t('oauth.identifiesAs', { name: info.client.name })}</p>
        ) : null}
        <p className="text-ink-muted">{t('oauth.redirectTo', { host: info.redirectHost })}</p>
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
            onClick(true);
          }}
        >
          {t('oauth.allow')}
        </Button>
        <Button
          aria-disabled={pending || undefined}
          onClick={() => {
            onClick(false);
          }}
          className="border border-line bg-surface text-ink"
        >
          {t('oauth.deny')}
        </Button>
      </div>
      <p role="status" aria-live="polite" className="sr-only">
        {pending ? t('oauth.pending') : ''}
      </p>
      <p className="text-sm text-ink-muted">{t('oauth.footnote')}</p>
    </Screen>
  );
}
