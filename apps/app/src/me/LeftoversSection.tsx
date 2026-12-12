import type { LeftoverPref } from '@prato/domain';
import { focusManager, onlineManager, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useEffect, useId, useRef, useState } from 'react';
import { SwitchField } from '@/components/form';
import { Notice, NoticeBox } from '@/components/notice';
import { DelayedLoadingState } from '@/components/states';
import { t } from '@/i18n';
import type { MessageKey } from '@/i18n';
import { leftoversKey } from './leftovers.ts';

type Feedback = { tone: 'success' | 'warning' | 'danger'; key: MessageKey } | null;

/**
 * "Sobras" (spec 032b AC7): the caller's own reheated-leftovers switch, saved on change with no
 * confirmation (DR-30). The `SharingSection` pattern with one key: the switch shows the in-flight
 * value while saving and ignores further changes; a failure may still have been applied, so it
 * stays `aria-disabled` until a re-read succeeds (retried on reconnect or focus if that fails
 * too). Writes carry only `{ eatsLeftovers }`, never a person id.
 */
export function LeftoversSection() {
  const queryClient = useQueryClient();
  const { leftovers: api } = useRouter().options.context;
  const titleId = useId();
  const query = useQuery({
    queryKey: leftoversKey,
    queryFn: () => api.get(),
    // Offline cold start fails into the error state, never a paused skeleton.
    networkMode: 'always',
  });
  const [inFlight, setInFlight] = useState<boolean | null>(null);
  const [awaitingServer, setAwaitingServer] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>(null);
  const requests = useRef(0);
  const unconfirmed = useRef(false);
  const mounted = useRef(true);
  const held = inFlight !== null || awaitingServer;

  function rereadWhenIdle() {
    if (requests.current > 0) return;
    queryClient.refetchQueries({ queryKey: leftoversKey }, { throwOnError: true }).then(
      () => {
        if (requests.current > 0) return;
        unconfirmed.current = false;
        setAwaitingServer(false);
        setFeedback((f) => (f?.key === 'screens.me.leftovers.unconfirmed' ? null : f));
      },
      () => {
        if (requests.current > 0) return;
        if (!mounted.current && unconfirmed.current) {
          queryClient.removeQueries({ queryKey: leftoversKey });
          return;
        }
        setFeedback({ tone: 'danger', key: 'screens.me.leftovers.unconfirmed' });
      },
    );
  }

  const reread = useRef(rereadWhenIdle);
  useEffect(() => {
    reread.current = rereadWhenIdle;
  });
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      // Fail closed: leaving with an unconfirmed save must not leave a stale value cached.
      if (unconfirmed.current) queryClient.removeQueries({ queryKey: leftoversKey });
    };
  }, [queryClient]);
  useEffect(() => {
    if (!awaitingServer) return;
    const retry = () => {
      if (onlineManager.isOnline() && focusManager.isFocused()) reread.current();
    };
    const offOnline = onlineManager.subscribe(retry);
    const offFocus = focusManager.subscribe(retry);
    return () => {
      offOnline();
      offFocus();
    };
  }, [awaitingServer]);

  function failed() {
    unconfirmed.current = true;
    setAwaitingServer(true);
    setFeedback({ tone: 'danger', key: 'screens.me.leftovers.failed' });
  }

  function change(on: boolean) {
    if (held) return;
    if (!onlineManager.isOnline()) {
      setFeedback({ tone: 'warning', key: 'screens.me.leftovers.offline' });
      return;
    }
    setInFlight(on);
    setFeedback(null);
    requests.current += 1;
    void queryClient.cancelQueries({ queryKey: leftoversKey });
    api
      .set(on)
      .then((res) => {
        if (res.ok) {
          queryClient.setQueryData<LeftoverPref>(leftoversKey, res.leftovers);
          setFeedback({ tone: 'success', key: 'screens.me.leftovers.saved' });
        } else {
          failed();
        }
      })
      .catch(() => {
        failed();
      })
      .finally(() => {
        requests.current -= 1;
        setInFlight(null);
        // Only a failure needs the server's word; on success `setQueryData` already holds it.
        if (unconfirmed.current) rereadWhenIdle();
      });
  }

  let body;
  if (query.isError && !query.data) {
    body = (
      <NoticeBox tone="danger" className="flex-col !items-start">
        <p>{t('screens.me.leftovers.loadFailed')}</p>
        <button
          type="button"
          onClick={() => {
            void query.refetch();
          }}
          className="min-h-11 min-w-11 rounded-input bg-primary px-4 text-on-primary"
        >
          {t('states.error.retry')}
        </button>
      </NoticeBox>
    );
  } else if (!query.data) {
    body = <DelayedLoadingState />;
  } else {
    const shown = inFlight ?? query.data.eatsLeftovers;
    body = (
      <>
        <SwitchField
          label={t('screens.me.leftovers.label')}
          description={t('screens.me.leftovers.hint')}
          checked={shown}
          pending={held}
          onCheckedChange={change}
        />
        <Notice tone="danger">{feedback?.tone === 'danger' ? t(feedback.key) : null}</Notice>
        <div role="status">
          {feedback && feedback.tone !== 'danger' ? (
            <NoticeBox tone={feedback.tone}>{t(feedback.key)}</NoticeBox>
          ) : null}
        </div>
        <p className="text-sm text-ink-muted">{t('screens.me.leftovers.note')}</p>
      </>
    );
  }

  return (
    <section aria-labelledby={titleId} className="mt-6 flex flex-col gap-3">
      <h2 id={titleId} className="text-xl">
        {t('screens.me.leftovers.title')}
      </h2>
      {body}
    </section>
  );
}
