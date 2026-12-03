import { onlineManager, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useRef, useState } from 'react';
import type { SubmitEvent } from 'react';
import { HOME } from '@/auth/continuation';
import { meQuery } from '@/auth/session';
import { useSignOut } from '@/auth/use-sign-out';
import { Button, TextField } from '@/components/form';
import { Notice } from '@/components/notice';
import { createFailure } from '@/household/errors';
import { t } from '@/i18n';
import type { MessageKey } from '@/i18n';
import { Screen } from '@/shell/Screen';

const PATH = '/casa/nova';
const FAILED: MessageKey = 'screens.household.create.errors.failed';

/**
 * Criar casa (spec 012c, AC3): one optional field and one tap. The typed name is kept on every
 * failure (DR-26); a second submit while one is pending is ignored.
 */
export function CriarCasa() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { auth, household } = router.options.context;
  const nameRef = useRef<HTMLInputElement>(null);
  const pendingRef = useRef(false);
  const [pending, setPending] = useState(false);
  const [name, setName] = useState('');
  const [nameError, setNameError] = useState<MessageKey | null>(null);
  const [formError, setFormError] = useState<MessageKey | null>(null);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const signOut = useSignOut();

  function unlock() {
    pendingRef.current = false;
    setPending(false);
  }

  /** `me` now carries the household; the `_app` guard reads it from the cache. */
  async function continueToApp() {
    setRefreshFailed(false);
    try {
      await queryClient.query({ ...meQuery(auth), staleTime: 0 });
      await router.navigate({ to: HOME, replace: true });
    } catch {
      // The household exists but `me` could not be refreshed: retry the refetch, never the POST.
      unlock();
      setRefreshFailed(true);
      return;
    }
    if (router.state.location.pathname === PATH) {
      unlock();
      setFormError(FAILED);
    }
  }

  async function create() {
    setNameError(null);
    setFormError(null);
    if (!onlineManager.isOnline()) {
      setFormError(FAILED);
      return;
    }
    pendingRef.current = true;
    setPending(true);
    const res = await household.create(name);
    if (res.ok) return continueToApp();
    const failure = createFailure(res.error);
    if (failure.kind === 'already') return continueToApp();
    unlock();
    if (failure.kind === 'name') {
      setNameError(failure.key);
      nameRef.current?.focus();
    } else {
      setFormError(failure.key);
    }
  }

  function onSubmit(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (pendingRef.current) return;
    create().catch(() => {
      unlock();
      setFormError(FAILED);
    });
  }

  return (
    <Screen title={t('screens.household.create.title')}>
      <form method="post" noValidate onSubmit={onSubmit} className="flex flex-1 flex-col gap-4">
        <TextField
          ref={nameRef}
          label={t('screens.household.create.name')}
          name="household-name"
          autoComplete="off"
          hint={t('screens.household.create.nameHint')}
          value={name}
          onChange={(e) => {
            setName(e.target.value);
          }}
          error={nameError ? t(nameError) : undefined}
        />
        <p className="text-ink-muted">{t('screens.household.create.inviteHint')}</p>
        <div className="mt-auto flex flex-col gap-3">
          <Notice tone="danger">{formError ? t(formError) : null}</Notice>
          <Notice tone="warning">
            {refreshFailed ? (
              <div className="flex flex-col items-start gap-1">
                <p>{t('screens.household.refreshFailed')}</p>
                <button
                  type="button"
                  className="inline-flex min-h-11 items-center bg-transparent font-semibold text-primary underline"
                  onClick={() => {
                    continueToApp().catch(() => {
                      setRefreshFailed(true);
                    });
                  }}
                >
                  {t('states.error.retry')}
                </button>
              </div>
            ) : null}
          </Notice>
          <Button type="submit" aria-disabled={pending || undefined}>
            {pending ? t('screens.household.create.pending') : t('screens.household.create.submit')}
          </Button>
        </div>
      </form>
      <div className="flex flex-col gap-3">
        <Notice tone="danger">
          {signOut.failed ? t('screens.me.account.signOutFailed') : null}
        </Notice>
        <Button
          aria-disabled={signOut.pending || undefined}
          onClick={signOut.onSignOut}
          className="border border-line bg-surface font-semibold text-ink"
        >
          {signOut.pending ? t('screens.me.account.signingOut') : t('screens.me.account.signOut')}
        </Button>
      </div>
    </Screen>
  );
}
