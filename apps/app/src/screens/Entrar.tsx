import { onlineManager, useQueryClient } from '@tanstack/react-query';
import { Link, useRouter, useRouterState } from '@tanstack/react-router';
import { useRef, useState } from 'react';
import type { SubmitEvent } from 'react';
import { afterAuth } from '@/auth/continuation';
import { signInErrorKey } from '@/auth/errors';
import { validateCredentials } from '@/auth/fields';
import type { FieldErrors } from '@/auth/fields';
import type { SignInErrorKey } from '@/auth/errors';
import { Button, PasswordField, TextField } from '@/components/form';
import { t } from '@/i18n';
import type { MessageKey } from '@/i18n';
import { Screen } from '@/shell/Screen';

type FormErrorKey = Exclude<SignInErrorKey, 'auth.fields.errors.emailInvalid'>;

const ENTRAR = '/entrar';

/** Entrar (spec 011b, AC5–AC7). Credentials only ever travel in the sign-in request body. */
export function Entrar() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { auth } = router.options.context;
  const searchStr = useRouterState({ select: (s) => s.location.searchStr });
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const pendingRef = useRef(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<FormErrorKey | null>(null);
  const [pending, setPending] = useState(false);

  async function submit() {
    const trimmed = email.trim();
    const errors = validateCredentials(trimmed, password);
    setFieldErrors(errors);
    setFormError(null);
    if (errors.email || errors.password) {
      (errors.email ? emailRef : passwordRef).current?.focus();
      return;
    }
    if (!onlineManager.isOnline()) {
      setFormError('auth.errors.offline');
      return;
    }
    pendingRef.current = true;
    setPending(true);
    const res = await auth.signIn(trimmed, password);
    if (res.ok) {
      // A second person on the same phone must never see the first one's cached data.
      queryClient.clear();
      setPassword('');
      const next = afterAuth(router.state.location.searchStr);
      if (next.kind !== 'app') return;
      try {
        await router.navigate({ href: next.href, replace: true });
      } catch {
        // Handled below: the location still shows Entrar.
      }
      // The guard bounced back (e.g. the session cookie was not stored): unlock the form.
      if (router.state.location.pathname === ENTRAR) fail('auth.errors.generic');
      return;
    }
    const key = signInErrorKey(res.error);
    if (key === 'auth.fields.errors.emailInvalid') {
      unlock();
      setFieldErrors({ email: key });
      emailRef.current?.focus();
    } else {
      fail(key);
    }
  }

  function unlock() {
    pendingRef.current = false;
    setPending(false);
  }

  function fail(key: FormErrorKey) {
    unlock();
    setFormError(key);
  }

  function onSubmit(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (pendingRef.current) return;
    submit().catch(() => {
      fail('auth.errors.generic');
    });
  }

  const fieldError = (k: MessageKey | undefined) => (k ? t(k) : undefined);

  return (
    <Screen title={t('auth.signIn.title')}>
      <form method="post" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        <TextField
          ref={emailRef}
          label={t('auth.fields.email')}
          type="email"
          name="email"
          autoComplete="username"
          value={email}
          onChange={(e) => {
            setEmail(e.target.value);
          }}
          error={fieldError(fieldErrors.email)}
        />
        <PasswordField
          ref={passwordRef}
          label={t('auth.fields.password')}
          name="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => {
            setPassword(e.target.value);
          }}
          error={fieldError(fieldErrors.password)}
        />
        <div role="alert" className="min-h-6 text-ink">
          {formError ? <p>{t(formError)}</p> : null}
        </div>
        <Button type="submit" aria-disabled={pending || undefined}>
          {pending ? t('auth.signIn.pending') : t('auth.signIn.submit')}
        </Button>
      </form>
      <p className="text-ink-muted">{t('auth.signIn.forgot')}</p>
      <p className="text-ink-muted">
        {t('auth.signIn.noAccount')}{' '}
        {/* The raw search string: `next` and 013a's signed OAuth query must survive unchanged. */}
        <Link
          to="/criar-conta"
          href={`/criar-conta${searchStr}`}
          className="inline-flex min-h-11 items-center font-semibold text-primary underline"
        >
          {t('auth.signUp.title')}
        </Link>
      </p>
    </Screen>
  );
}
