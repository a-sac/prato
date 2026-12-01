import { onlineManager, useQueryClient } from '@tanstack/react-query';
import { Link, useRouter, useRouterState } from '@tanstack/react-router';
import { useRef, useState } from 'react';
import type { SubmitEvent } from 'react';
import { afterAuth } from '@/auth/continuation';
import { SIGN_UP_FIELD_KEYS, signUpErrorKey } from '@/auth/errors';
import type { SignUpErrorKey } from '@/auth/errors';
import { EMAIL_SHAPE } from '@/auth/fields';
import {
  MAX_NAME_LENGTH,
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
  PASSWORD_RULES,
  checkName,
  checkPassword,
} from '@/auth/limits';
import { Button, PasswordField, TextField } from '@/components/form';
import { t } from '@/i18n';
import type { MessageKey } from '@/i18n';
import { Screen } from '@/shell/Screen';

type Field = 'name' | 'email' | 'password';
type FieldErrors = Partial<Record<Field, MessageKey>>;
type FormErrorKey = Exclude<SignUpErrorKey, keyof typeof SIGN_UP_FIELD_KEYS>;

const CRIAR_CONTA = '/criar-conta';
const VARS = { min: MIN_PASSWORD_LENGTH, max: MAX_PASSWORD_LENGTH };

function validate(name: string, email: string, password: string): FieldErrors {
  const errors: FieldErrors = {};
  const n = checkName(name);
  if (n === 'required') errors.name = 'auth.fields.errors.nameRequired';
  if (n === 'tooLong') errors.name = 'auth.fields.errors.nameTooLong';
  if (email === '') errors.email = 'auth.fields.errors.emailRequired';
  else if (!EMAIL_SHAPE.test(email)) errors.email = 'auth.fields.errors.emailInvalid';
  const p = checkPassword(password);
  if (p === 'tooShort') errors.password = 'auth.fields.errors.passwordTooShort';
  if (p === 'tooLong') errors.password = 'auth.fields.errors.passwordTooLong';
  return errors;
}

const isFieldKey = (k: SignUpErrorKey): k is keyof typeof SIGN_UP_FIELD_KEYS =>
  k in SIGN_UP_FIELD_KEYS;

/**
 * Criar conta (spec 011d, AC1–AC4). Credentials only travel in the sign-up request body, and the
 * response body is never read: after success the guard asks `/api/me`.
 */
export function CriarConta() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { auth } = router.options.context;
  const searchStr = useRouterState({ select: (s) => s.location.searchStr });
  const nameRef = useRef<HTMLInputElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const pendingRef = useRef(false);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<FormErrorKey | null>(null);
  const [pending, setPending] = useState(false);

  function showFieldErrors(errors: FieldErrors): boolean {
    setFieldErrors(errors);
    const first = (['name', 'email', 'password'] as const).find((f) => errors[f]);
    if (!first) return false;
    ({ name: nameRef, email: emailRef, password: passwordRef })[first].current?.focus();
    return true;
  }

  async function submit() {
    const trimmedName = name.trim();
    const trimmedEmail = email.trim();
    setFormError(null);
    if (showFieldErrors(validate(trimmedName, trimmedEmail, password))) return;
    if (!onlineManager.isOnline()) {
      setFormError('auth.errors.offline');
      return;
    }
    pendingRef.current = true;
    setPending(true);
    const res = await auth.signUp(trimmedName, trimmedEmail, password);
    if (res.ok) {
      // A second person on the same phone must never see the first one's cached data.
      queryClient.clear();
      setPassword('');
      const next = afterAuth(router.state.location.searchStr);
      if (next.kind !== 'app') return;
      try {
        await router.navigate({ href: next.href, replace: true });
      } catch {
        // Handled below: the location still shows Criar conta.
      }
      if (router.state.location.pathname === CRIAR_CONTA) fail('auth.errors.generic');
      return;
    }
    const key = signUpErrorKey(res.error);
    unlock();
    if (isFieldKey(key)) showFieldErrors({ [SIGN_UP_FIELD_KEYS[key]]: key });
    else setFormError(key);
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
        <div role="alert" className="min-h-6 text-ink">
          {formError ? <p>{t(formError)}</p> : null}
        </div>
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
