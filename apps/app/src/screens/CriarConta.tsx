import { Link, useRouter, useRouterState } from '@tanstack/react-router';
import { useRef, useState } from 'react';
import type { SubmitEvent } from 'react';
import { signedOAuthQuery } from '@/auth/continuation';
import { SIGN_UP_FIELD_KEYS, signUpErrorKey } from '@/auth/errors';
import type { SignUpErrorKey } from '@/auth/errors';
import { validateSignUp } from '@/auth/fields';
import type { SignUpFieldErrors } from '@/auth/fields';
import {
  MAX_NAME_LENGTH,
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
  PASSWORD_RULES,
} from '@/auth/limits';
import { useAuthSubmit } from '@/auth/use-auth-submit';
import { Button, PasswordField, TextField } from '@/components/form';
import { Notice } from '@/components/notice';
import { t } from '@/i18n';
import type { MessageKey } from '@/i18n';
import { Screen } from '@/shell/Screen';

const CRIAR_CONTA = '/criar-conta';
const VARS = { min: MIN_PASSWORD_LENGTH, max: MAX_PASSWORD_LENGTH };

const isFieldKey = (k: SignUpErrorKey): k is keyof typeof SIGN_UP_FIELD_KEYS =>
  k in SIGN_UP_FIELD_KEYS;

/**
 * Criar conta (spec 011d, AC1–AC4). Credentials only travel in the sign-up request body, and the
 * response body is never read: after success the guard asks `/api/me`.
 */
export function CriarConta() {
  const router = useRouter();
  const { auth } = router.options.context;
  const searchStr = useRouterState({ select: (s) => s.location.searchStr });
  const nameRef = useRef<HTMLInputElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fieldErrors, setFieldErrors] = useState<SignUpFieldErrors>({});

  function showFieldErrors(errors: SignUpFieldErrors): boolean {
    setFieldErrors(errors);
    const first = (['name', 'email', 'password'] as const).find((f) => errors[f]);
    if (!first) return false;
    ({ name: nameRef, email: emailRef, password: passwordRef })[first].current?.focus();
    return true;
  }

  const { pending, formError, setFormError, run, submit } = useAuthSubmit({
    path: CRIAR_CONTA,
    onSuccess: () => {
      setPassword('');
    },
    onError: (error) => {
      const key = signUpErrorKey(error);
      if (!isFieldKey(key)) return key;
      showFieldErrors({ [SIGN_UP_FIELD_KEYS[key]]: key });
      return null;
    },
  });

  async function validateAndRun() {
    const trimmedName = name.trim();
    const trimmedEmail = email.trim();
    setFormError(null);
    if (showFieldErrors(validateSignUp(trimmedName, trimmedEmail, password))) return;
    await run(() => auth.signUp(trimmedName, trimmedEmail, password, signedOAuthQuery(searchStr)));
  }

  function onSubmit(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    submit(validateAndRun);
  }

  const fieldError = (k: MessageKey | undefined) => (k ? t(k, VARS) : undefined);
  const nameError = (k: MessageKey | undefined) => (k ? t(k, { max: MAX_NAME_LENGTH }) : undefined);

  return (
    <Screen title={t('auth.signUp.title')}>
      <form method="post" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        <TextField
          ref={nameRef}
          label={t('auth.fields.name')}
          name="name"
          autoComplete="name"
          autoCapitalize="words"
          value={name}
          onChange={(e) => {
            setName(e.target.value);
          }}
          error={nameError(fieldErrors.name)}
        />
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
          autoComplete="new-password"
          passwordrules={PASSWORD_RULES}
          hint={t('auth.fields.passwordHint', { min: MIN_PASSWORD_LENGTH })}
          value={password}
          onChange={(e) => {
            setPassword(e.target.value);
          }}
          error={fieldError(fieldErrors.password)}
        />
        <Notice tone="danger">{formError ? t(formError) : null}</Notice>
        <Button type="submit" aria-disabled={pending || undefined}>
          {pending ? t('auth.signUp.pending') : t('auth.signUp.submit')}
        </Button>
      </form>
      <p className="text-ink-muted">
        {t('auth.signUp.haveAccount')}{' '}
        <Link
          to="/entrar"
          href={`/entrar${searchStr}`}
          className="inline-flex min-h-11 items-center font-semibold text-primary underline"
        >
          {t('auth.signIn.title')}
        </Link>
      </p>
    </Screen>
  );
}
