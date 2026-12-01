import { onlineManager, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useRef, useState } from 'react';
import type { SubmitEvent } from 'react';
import { afterAuth } from '@/auth/continuation';
import { signInErrorKey } from '@/auth/errors';
import type { SignInErrorKey } from '@/auth/errors';
import { Button, PasswordField, TextField } from '@/components/form';
import { t } from '@/i18n';
import type { MessageKey } from '@/i18n';
import { Screen } from '@/shell/Screen';

const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface FieldErrors {
  email?: MessageKey;
  password?: MessageKey;
}
type FormErrorKey = Exclude<SignInErrorKey, 'auth.fields.errors.emailInvalid'>;

function validate(email: string, password: string): FieldErrors {
  const errors: FieldErrors = {};
  if (email === '') errors.email = 'auth.fields.errors.emailRequired';
  else if (!EMAIL_SHAPE.test(email)) errors.email = 'auth.fields.errors.emailInvalid';
  if (password === '') errors.password = 'auth.fields.errors.passwordRequired';
  return errors;
}

const noAutoFix = {
  autoCapitalize: 'none',
  autoCorrect: 'off',
  spellCheck: false,
} as const;

/** Entrar (spec 011b, AC5–AC7). Credentials only ever travel in the sign-in request body. */
export function Entrar() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { auth } = router.options.context;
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
    const errors = validate(trimmed, password);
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
      const next = afterAuth(router.state.location.searchStr);
      if (next.kind === 'app') await router.navigate({ href: next.href, replace: true });
      return;
    }
    pendingRef.current = false;
    setPending(false);
    const key = signInErrorKey(res.error);
    if (key === 'auth.fields.errors.emailInvalid') {
      setFieldErrors({ email: key });
      emailRef.current?.focus();
    } else {
      setFormError(key);
    }
  }

  function onSubmit(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (pendingRef.current) return;
    void submit();
  }

  const fieldError = (k: MessageKey | undefined) => (k ? t(k) : undefined);

  return (
    <Screen title={t('auth.signIn.title')}>
      <form method="post" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        <TextField
          inputRef={emailRef}
          label={t('auth.fields.email')}
          type="email"
          name="email"
          autoComplete="username"
          {...noAutoFix}
          value={email}
          onChange={(e) => {
            setEmail(e.target.value);
          }}
          error={fieldError(fieldErrors.email)}
        />
        <PasswordField
          inputRef={passwordRef}
          label={t('auth.fields.password')}
          name="password"
          autoComplete="current-password"
          {...noAutoFix}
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
    </Screen>
  );
}
