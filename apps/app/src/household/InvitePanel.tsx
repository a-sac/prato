import { onlineManager, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { Suspense, lazy, useEffect, useRef, useState } from 'react';
import type { SubmitEvent } from 'react';
import { nativeNeutralButtonClass } from '@/components/button-classes';
import { Button, TextField } from '@/components/form';
import { Notice } from '@/components/notice';
import { t } from '@/i18n';
import type { MessageKey } from '@/i18n';
import type { HouseholdInvite } from './api.ts';
import { inviteFailure } from './errors.ts';
import { householdKey, updateHousehold } from './query.ts';

// React Aria stays out of the entry chunk (ADR-063, 012e notes); the PWA still precaches the chunk.
const AlertDialog = lazy(() =>
  import('@/components/alert-dialog').then((m) => ({ default: m.AlertDialog })),
);

const FAILED: MessageKey = 'screens.household.invite.errors.failed';

const dateFormat = new Intl.DateTimeFormat('pt-PT', {
  timeZone: 'Europe/Lisbon',
  dateStyle: 'long',
  timeStyle: 'short',
});

/** pt-PT date and time in Europe/Lisbon; an unparsable value is never shown raw. */
export function inviteDate(iso: string): string {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? '' : dateFormat.format(ms);
}

const isAbort = (e: unknown) =>
  typeof e === 'object' && e !== null && (e as { name?: unknown }).name === 'AbortError';

interface Link {
  url: string;
  expiresAt: string;
}

/** What to focus after a state change: the button that was pressed is gone by then. */
type FocusTarget = 'email' | 'link' | null;

/**
 * Owner invite panel (spec 012e AC11–AC14). States: (a) no invite: email + "Criar ligação";
 * (b) just created: the link, shown once; (c) open after a reload: who and until when, plus a new
 * link or cancel; (d) expired: plus a new link. The link lives only in this component's state:
 * never in the Query cache, storage, the URL or logs.
 */
export function InvitePanel({
  invite,
  onError,
}: {
  invite: HouseholdInvite | null;
  /** The danger outcome lives in the parent: a refetch can unmount this panel. */
  onError: (key: MessageKey | null) => void;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { household } = router.options.context;
  const emailRef = useRef<HTMLInputElement>(null);
  const linkRef = useRef<HTMLInputElement>(null);
  const pendingRef = useRef(false);
  const [pending, setPending] = useState(false);
  const [created, setCreated] = useState<Link | null>(null);
  const [email, setEmail] = useState('');
  const [emailError, setEmailError] = useState<MessageKey | null>(null);
  const setError = onError;
  const [warning, setWarning] = useState<MessageKey | null>(null);
  const [status, setStatus] = useState<MessageKey | null>(null);
  // Set together with the state change that removes the pressed button; applied after render.
  const focusRef = useRef<FocusTarget>(null);

  useEffect(() => {
    const target = focusRef.current;
    // The new state may arrive in a later render (the cached view updates separately).
    const el = target === 'email' ? emailRef.current : target === 'link' ? linkRef.current : null;
    if (!el) return;
    focusRef.current = null;
    el.focus();
  });

  const view = created
    ? 'created'
    : invite?.status === 'open'
      ? 'open'
      : invite?.status === 'expired'
        ? 'expired'
        : 'none';

  function clearMessages() {
    setEmailError(null);
    setError(null);
    setWarning(null);
    setStatus(null);
  }

  function unlock() {
    pendingRef.current = false;
    setPending(false);
  }

  /** Runs one request at a time; anything thrown is the generic failure. */
  function run(task: () => Promise<void>, failed: MessageKey) {
    if (pendingRef.current) return;
    clearMessages();
    if (!onlineManager.isOnline()) {
      setError(failed);
      return;
    }
    pendingRef.current = true;
    setPending(true);
    task()
      .catch(() => {
        setError(failed);
      })
      .finally(unlock);
  }

  function createLink(to: string, hasField: boolean) {
    run(async () => {
      const res = await household.createInvite(to);
      if (res.ok) {
        setCreated({ url: res.url, expiresAt: res.expiresAt });
        setEmail('');
        focusRef.current = 'link';
        void queryClient.invalidateQueries({ queryKey: householdKey });
        return;
      }
      const failure = inviteFailure(res.error);
      if (failure.kind === 'field' && hasField) {
        setEmailError(failure.key);
        emailRef.current?.focus();
        return;
      }
      setError(failure.key);
      if (failure.kind === 'refetch') {
        void queryClient.invalidateQueries({ queryKey: householdKey });
      }
    }, FAILED);
  }

  function cancel() {
    run(async () => {
      const res = await household.revokeInvite();
      if (!res.ok) {
        setError('screens.household.invite.cancelFailed');
        return;
      }
      setCreated(null);
      updateHousehold(queryClient, (v) => ({ ...v, invite: null }));
      void queryClient.invalidateQueries({ queryKey: householdKey });
      setStatus('screens.household.invite.cancelled');
      focusRef.current = 'email';
    }, 'screens.household.invite.cancelFailed');
  }

  async function copy(url: string) {
    setStatus(null);
    setWarning(null);
    try {
      // `clipboard` is missing outside a secure context; the fallback keeps the link selectable.
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- see above
      if (!navigator.clipboard) throw new Error('no_clipboard');
      await navigator.clipboard.writeText(url);
      setStatus('screens.household.invite.copied');
    } catch {
      linkRef.current?.focus();
      linkRef.current?.select();
      setWarning('screens.household.invite.copyFailed');
    }
  }

  async function share(url: string) {
    setStatus(null);
    setWarning(null);
    try {
      // No name or email in the shared text (AC12).
      await navigator.share({
        title: t('screens.household.invite.shareTitle'),
        text: t('screens.household.invite.shareText'),
        url,
      });
    } catch (e) {
      if (isAbort(e)) return;
      await copy(url);
    }
  }

  const canShare = typeof navigator !== 'undefined' && 'share' in navigator;

  function onSubmit(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    createLink(email, true);
  }

  const newLinkButton = (to: string) => (
    <Button
      aria-disabled={pending || undefined}
      onClick={() => {
        createLink(to, false);
      }}
    >
      {pending ? t('screens.household.invite.creating') : t('screens.household.invite.newLink')}
    </Button>
  );

  return (
    <section aria-labelledby="convidar" className="flex flex-col gap-3">
      <h2 id="convidar" className="text-xl">
        {t('screens.household.invite.title')}
      </h2>
      {view === 'none' ? (
        <form method="post" noValidate onSubmit={onSubmit} className="flex flex-col gap-3">
          <TextField
            ref={emailRef}
            type="email"
            inputMode="email"
            autoComplete="off"
            name="invite-email"
            label={t('screens.household.invite.email')}
            value={email}
            onChange={(e) => {
              setEmail(e.target.value);
            }}
            error={emailError ? t(emailError) : undefined}
          />
          <Button type="submit" aria-disabled={pending || undefined} className="self-start">
            {pending
              ? t('screens.household.invite.creating')
              : t('screens.household.invite.create')}
          </Button>
        </form>
      ) : null}
      {view === 'created' && created ? (
        <div className="flex flex-col gap-3">
          <TextField
            ref={linkRef}
            readOnly
            name="invite-link"
            autoComplete="off"
            label={t('screens.household.invite.link')}
            value={created.url}
            hint={t('screens.household.invite.validUntil', { date: inviteDate(created.expiresAt) })}
            onFocus={(e) => {
              e.currentTarget.select();
            }}
          />
          <p className="text-ink-muted">{t('screens.household.invite.onceHint')}</p>
          <div className="flex flex-wrap gap-3">
            <Button
              onClick={() => {
                void copy(created.url);
              }}
            >
              {t('screens.household.invite.copy')}
            </Button>
            {canShare ? (
              <Button
                className={nativeNeutralButtonClass}
                onClick={() => {
                  void share(created.url);
                }}
              >
                {t('screens.household.invite.share')}
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
      {view === 'open' && invite ? (
        <div className="flex flex-col gap-3">
          <p className="[overflow-wrap:anywhere]">
            {t('screens.household.invite.open', {
              email: invite.email,
              date: inviteDate(invite.expiresAt),
            })}
          </p>
          <div className="flex flex-wrap gap-3">
            {newLinkButton(invite.email)}
            <Suspense
              fallback={
                <Button aria-disabled="true" className={nativeNeutralButtonClass}>
                  {t('screens.household.invite.cancel')}
                </Button>
              }
            >
              <AlertDialog
                triggerLabel={t('screens.household.invite.cancel')}
                title={t('screens.household.invite.dialog.title')}
                description={t('screens.household.invite.dialog.body')}
                cancelLabel={t('screens.household.invite.dialog.keep')}
                actionLabel={t('screens.household.invite.dialog.confirm')}
                onAction={cancel}
              />
            </Suspense>
          </div>
        </div>
      ) : null}
      {view === 'expired' && invite ? (
        <div className="flex flex-col gap-3">
          <p className="[overflow-wrap:anywhere]">
            {t('screens.household.invite.expired', { email: invite.email })}
          </p>
          <div className="flex flex-wrap gap-3">{newLinkButton(invite.email)}</div>
        </div>
      ) : null}
      <Notice tone="success">{status ? t(status) : null}</Notice>
      <Notice tone="warning">{warning ? t(warning) : null}</Notice>
    </section>
  );
}
