import { onlineManager, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import { meKey } from '@/auth/session';
import { DelayedLoadingState } from '@/components/states';
import { Button } from '@/components/form';
import { nativeNeutralButtonClass } from '@/components/button-classes';
import { Notice } from '@/components/notice';
import { t } from '@/i18n';
import type { MessageKey } from '@/i18n';
import { useOnline } from '@/lib/use-online';
import { ClaudeLoadError } from './api.ts';
import type { Connection, ConnectionClient } from './api.ts';
import { connectionsKey, connectionsQuery } from './query.ts';

const dateFormat = new Intl.DateTimeFormat('pt-PT', {
  timeZone: 'Europe/Lisbon',
  dateStyle: 'long',
});

/** pt-PT long date in Europe/Lisbon; an unparsable value is omitted (empty string). */
export function connectedDate(iso: string): string {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? '' : dateFormat.format(ms);
}

/** The label comes only from `client`: names and hosts are claims by the registering app. */
const LABELS: Record<ConnectionClient, MessageKey> = {
  claude: 'screens.claude.list.claude',
  claudeLocal: 'screens.claude.list.claudeLocal',
  unverified: 'screens.claude.list.unverified',
};

/**
 * "As tuas ligações" (spec 014 AC5–AC10): the caller's own connections and "Desligar". No dialog
 * (ADR-065): disconnecting is reversible by connecting again. One request at a time.
 */
export function ConnectionList() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { claude } = router.options.context;
  const query = useQuery(connectionsQuery(claude));
  const online = useOnline();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const pendingRef = useRef(false);
  /** The connection id being revoked, or 'all'. */
  const [pending, setPending] = useState<string | null>(null);
  const [status, setStatus] = useState<MessageKey | null>(null);
  const [danger, setDanger] = useState<MessageKey | null>(null);
  const [warning, setWarning] = useState<MessageKey | null>(null);

  const loadStatus = query.error instanceof ClaudeLoadError ? query.error.status : undefined;
  useEffect(() => {
    // 011b's session watch takes the person to Entrar once `me` is null.
    if (loadStatus === 401) void queryClient.invalidateQueries({ queryKey: meKey });
  }, [loadStatus, queryClient]);

  const { isError, refetch } = query;
  const wasOnline = useRef(online);
  useEffect(() => {
    // An errored load has no data, so Query's own reconnect refetch skips it: do it here, once
    // per reconnect (never in a loop while online).
    if (online && !wasOnline.current && isError) void refetch();
    wasOnline.current = online;
  }, [online, isError, refetch]);

  function revoke(id: string | undefined) {
    if (pendingRef.current) return;
    setStatus(null);
    setDanger(null);
    setWarning(null);
    if (!onlineManager.isOnline()) {
      setWarning('screens.claude.list.offlineRevoke');
      return;
    }
    pendingRef.current = true;
    setPending(id ?? 'all');
    claude
      .revoke(id)
      .then((res) => {
        if (!res.ok && res.error !== 'network' && res.error.status === 401) {
          void queryClient.invalidateQueries({ queryKey: meKey });
        }
        // 404: already gone, which is what was asked for.
        const gone = res.ok || (res.error !== 'network' && res.error.status === 404);
        if (!gone) {
          setDanger('screens.claude.list.revokeFailed');
          return;
        }
        // The server says it is gone: drop it locally so a failed refetch cannot show it again.
        queryClient.setQueryData<Connection[]>(connectionsKey, (old) =>
          old && id !== undefined ? old.filter((c) => c.id !== id) : [],
        );
        setStatus(
          id === undefined
            ? 'screens.claude.list.disconnectedAll'
            : 'screens.claude.list.disconnected',
        );
        headingRef.current?.focus();
        // Not awaited: a slow or failing refetch must not delay the status (the cache is right).
        void queryClient.invalidateQueries({ queryKey: connectionsKey });
      })
      .catch(() => {
        setDanger('screens.claude.list.revokeFailed');
      })
      .finally(() => {
        pendingRef.current = false;
        setPending(null);
      });
  }

  const rows = query.data;
  let body;
  if (rows) {
    body =
      rows.length === 0 ? (
        <div className="flex flex-col gap-1 py-2">
          <h3 className="text-lg">{t('screens.claude.list.emptyTitle')}</h3>
          <p className="text-ink-muted">{t('screens.claude.list.emptyBody')}</p>
        </div>
      ) : (
        <>
          <ul className="flex flex-col gap-3">
            {rows.map((c) => {
              const label = t(LABELS[c.client]);
              const date = connectedDate(c.since);
              const busy = pending === c.id;
              return (
                <li
                  key={c.id}
                  className="flex flex-col gap-2 rounded-input border border-line bg-surface p-3"
                >
                  <p className="font-semibold [overflow-wrap:anywhere]">{label}</p>
                  {c.client === 'unverified' ? (
                    <p className="text-ink-muted">{t('screens.claude.list.unverifiedHint')}</p>
                  ) : null}
                  {date ? (
                    <p className="text-ink-muted">{t('screens.claude.list.since', { date })}</p>
                  ) : null}
                  <Button
                    aria-disabled={pending !== null || undefined}
                    {...(busy
                      ? {}
                      : {
                          'aria-label': date
                            ? t('screens.claude.list.disconnectLabel', { label, date })
                            : t('screens.claude.list.disconnectLabelNoDate', { label }),
                        })}
                    onClick={() => {
                      revoke(c.id);
                    }}
                    className={`self-start ${nativeNeutralButtonClass}`}
                  >
                    {busy
                      ? t('screens.claude.list.disconnecting')
                      : t('screens.claude.list.disconnect')}
                  </Button>
                </li>
              );
            })}
          </ul>
          {rows.length >= 2 ? (
            <Button
              aria-disabled={pending !== null || undefined}
              onClick={() => {
                revoke(undefined);
              }}
              className={`mt-3 self-start ${nativeNeutralButtonClass}`}
            >
              {pending === 'all'
                ? t('screens.claude.list.disconnecting')
                : t('screens.claude.list.disconnectAll')}
            </Button>
          ) : null}
        </>
      );
  } else if (query.isError) {
    body = !online ? (
      <Notice tone="warning">{t('screens.claude.list.offlineLoad')}</Notice>
    ) : (
      <div className="flex flex-col gap-3">
        <Notice tone="danger">{t('screens.claude.list.loadFailed')}</Notice>
        <Button
          onClick={() => {
            void query.refetch();
          }}
          className={`self-start ${nativeNeutralButtonClass}`}
        >
          {t('screens.claude.list.retry')}
        </Button>
      </div>
    );
  } else {
    body = <DelayedLoadingState />;
  }

  return (
    <section aria-labelledby="claude-ligacoes" className="flex flex-col gap-3">
      <h2
        id="claude-ligacoes"
        ref={headingRef}
        tabIndex={-1}
        className="text-xl focus:outline-none"
      >
        {t('screens.claude.list.title')}
      </h2>
      {body}
      <Notice tone="success">{status ? t(status) : null}</Notice>
      <Notice tone="danger">{danger ? t(danger) : null}</Notice>
      <Notice tone="warning">{warning ? t(warning) : null}</Notice>
    </section>
  );
}
