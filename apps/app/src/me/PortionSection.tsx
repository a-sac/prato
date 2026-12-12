import { PREF_SCALES } from '@prato/domain';
import type { PortionPref } from '@prato/domain';
import { focusManager, onlineManager, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useEffect, useId, useRef, useState } from 'react';
import { SelectField } from '@/components/form';
import { Notice, NoticeBox } from '@/components/notice';
import { DelayedLoadingState } from '@/components/states';
import { t } from '@/i18n';
import type { MessageKey } from '@/i18n';
import { PORTION_LABEL, portionKey } from './portion.ts';

type Feedback = { tone: 'success' | 'warning' | 'danger'; key: MessageKey } | null;

/**
 * "Porção habitual" (spec 031b AC5–AC7): the caller's own usual portion, saved on change with no
 * confirmation (DR-30). A reduced copy of `SharingSection`'s pattern with one key: the select shows
 * the in-flight value while saving and ignores further changes; a failure may still have been
 * applied, so the select stays `aria-disabled` until a re-read succeeds (retried on reconnect or
 * focus if that fails too). Writes carry only `{ scale }`, never a person id.
 */
export function PortionSection() {
  const queryClient = useQueryClient();
  const { portion: api } = useRouter().options.context;
  const titleId = useId();
  const query = useQuery({
    queryKey: portionKey,
    queryFn: () => api.get(),
    // Offline cold start fails into the error state, never a paused skeleton.
    networkMode: 'always',
  });
  const [inFlight, setInFlight] = useState<number | null>(null);
  const [awaitingServer, setAwaitingServer] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>(null);
  const requests = useRef(0);
  const unconfirmed = useRef(false);
  const mounted = useRef(true);
  const held = inFlight !== null || awaitingServer;

  function rereadWhenIdle() {
    if (requests.current > 0) return;
    queryClient.refetchQueries({ queryKey: portionKey }, { throwOnError: true }).then(
      () => {
        if (requests.current > 0) return;
        unconfirmed.current = false;
        setAwaitingServer(false);
        setFeedback((f) => (f?.key === 'screens.me.portion.unconfirmed' ? null : f));
      },
      () => {
        if (requests.current > 0) return;
        if (!mounted.current && unconfirmed.current) {
          queryClient.removeQueries({ queryKey: portionKey });
          return;
        }
        setFeedback({ tone: 'danger', key: 'screens.me.portion.unconfirmed' });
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
      if (unconfirmed.current) queryClient.removeQueries({ queryKey: portionKey });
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
    setFeedback({ tone: 'danger', key: 'screens.me.portion.failed' });
  }

  function change(scale: number) {
    if (held || !PREF_SCALES.includes(scale)) return;
    if (!onlineManager.isOnline()) {
      setFeedback({ tone: 'warning', key: 'screens.me.portion.offline' });
      return;
    }
    setInFlight(scale);
    setFeedback(null);
    requests.current += 1;
    void queryClient.cancelQueries({ queryKey: portionKey });
    api
      .set(scale)
      .then((res) => {
        if (res.ok) {
          queryClient.setQueryData<PortionPref>(portionKey, res.portion);
          setFeedback({ tone: 'success', key: 'screens.me.portion.saved' });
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
        <p>{t('screens.me.portion.loadFailed')}</p>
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
    const shown = inFlight ?? query.data.scale;
    body = (
      <>
        <SelectField
          label={t('screens.me.portion.label')}
          hint={t('screens.me.portion.hint')}
          value={String(shown)}
          aria-disabled={held || undefined}
          onChange={(e) => {
            change(Number(e.target.value));
          }}
        >
          {PREF_SCALES.map((s) => (
            <option key={s} value={String(s)}>
              {t(PORTION_LABEL[String(s)] ?? 'screens.me.portion.options.one')}
            </option>
          ))}
        </SelectField>
        <Notice tone="danger">{feedback?.tone === 'danger' ? t(feedback.key) : null}</Notice>
        <div role="status">
          {feedback && feedback.tone !== 'danger' ? (
            <NoticeBox tone={feedback.tone}>{t(feedback.key)}</NoticeBox>
          ) : null}
        </div>
        <p className="text-sm text-ink-muted">{t('screens.me.portion.sharedNote')}</p>
      </>
    );
  }

  return (
    <section aria-labelledby={titleId} className="mt-6 flex flex-col gap-3">
      <h2 id={titleId} className="text-xl">
        {t('screens.me.portion.title')}
      </h2>
      {body}
    </section>
  );
}
