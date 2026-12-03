import { Link, useRouter, useRouterState } from '@tanstack/react-router';
import { useRef, useState } from 'react';
import type { SubmitEvent } from 'react';
import { ENTRAR, signedOAuthQuery } from '@/auth/continuation';
import { signInErrorKey } from '@/auth/errors';
import { validateCredentials } from '@/auth/fields';
import type { FieldErrors } from '@/auth/fields';
import { useAuthSubmit } from '@/auth/use-auth-submit';
import { Button, PasswordField, TextField } from '@/components/form';
import { Notice } from '@/components/notice';
import { t } from '@/i18n';
import type { MessageKey } from '@/i18n';
import { Screen } from '@/shell/Screen';

/** Entrar (spec 011b, AC5–AC7). Credentials only ever travel in the sign-in request body. */
export function Entrar() {
  const router = useRouter();
  const { auth } = router.options.context;
  const searchStr = useRouterState({ select: (s) => s.location.searchStr });
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const { pending, formError, setFormError, run, submit } = useAuthSubmit({
    path: ENTRAR,
    onSuccess: () => {
      setPassword('');
    },
    onError: (error) => {
      const key = signInErrorKey(error);
      if (key !== 'auth.fields.errors.emailInvalid') return key;
      setFieldErrors({ email: key });
      emailRef.current?.focus();
      return null;
    },
  });

  async function validateAndRun() {
    const trimmed = email.trim();
    const errors = validateCredentials(trimmed, password);
    setFieldErrors(errors);
    setFormError(null);
    if (errors.email || errors.password) {
      (errors.email ? emailRef : passwordRef).current?.focus();
      return;
    }
    await run(() => auth.signIn(trimmed, password, signedOAuthQuery(searchStr)));
  }

  function onSubmit(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    submit(validateAndRun);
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
        <Notice tone="danger">{formError ? t(formError) : null}</Notice>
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
