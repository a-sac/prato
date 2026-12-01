/**
 * Hand-written form primitives with shadcn names and shape (no cva/radix; ADR-053). Tokens only:
 * `rounded-input`, `border-line`, `bg-surface`, `min-h-11` (44px).
 */
import { CircleAlert, Eye, EyeOff } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import type { ButtonHTMLAttributes, InputHTMLAttributes, RefObject } from 'react';
import { t } from '@/i18n';
import { cn } from '@/lib/utils';

export function Button({
  className,
  type = 'button',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type={type}
      className={cn(
        'flex min-h-11 min-w-11 items-center justify-center rounded-input bg-primary px-4 font-semibold text-on-primary aria-disabled:opacity-70',
        className,
      )}
      {...props}
    />
  );
}

type FieldProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'id' | 'type'> & {
  label: string;
  /** Already-translated error text; sets `aria-invalid` and `aria-describedby`. */
  error?: string | undefined;
  /** Already-translated, always-visible hint, linked by `aria-describedby`. */
  hint?: string | undefined;
  ref: RefObject<HTMLInputElement | null>;
};

/** `aria-describedby`: the error first (what to fix), then the hint. */
function describedBy(id: string, error?: string, hint?: string): string | undefined {
  const ids = [error ? `${id}-erro` : '', hint ? `${id}-dica` : ''].filter(Boolean);
  return ids.length ? ids.join(' ') : undefined;
}

function FieldHint({ id, hint }: { id: string; hint?: string | undefined }) {
  if (!hint) return null;
  return (
    <p id={`${id}-dica`} className="text-sm text-ink-muted">
      {hint}
    </p>
  );
}

/** No autocapitalise, autocorrect or spellcheck: credentials must reach the server as typed. */
export const noAutoFix = {
  autoCapitalize: 'none',
  autoCorrect: 'off',
  spellCheck: false,
} as const;

const inputClass =
  'min-h-11 w-full rounded-input border border-field-border bg-surface px-3 text-base text-ink aria-invalid:border-danger aria-invalid:border-2';

function FieldError({ id, error }: { id: string; error?: string | undefined }) {
  if (!error) return null;
  return (
    <p id={id} className="flex items-start gap-1.5 text-sm font-medium text-danger">
      <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      {error}
    </p>
  );
}

export function TextField({
  label,
  error,
  hint,
  ref,
  type = 'text',
  className,
  ...props
}: FieldProps & { type?: 'text' | 'email' }) {
  const id = useId();
  const errId = `${id}-erro`;
  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      <label htmlFor={id} className="font-semibold">
        {label}
      </label>
      <input
        ref={ref}
        id={id}
        type={type}
        {...(type === 'email' ? noAutoFix : {})}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy(id, error, hint)}
        className={inputClass}
        {...props}
      />
      <FieldHint id={id} hint={hint} />
      <FieldError id={errId} error={error} />
    </div>
  );
}

/**
 * Password input with a show/hide toggle. The toggle keeps value and focus, and the field is back
 * to `type="password"` on submit (synchronously, before the browser's password manager looks) and
 * on unmount. No `maxLength`: pasted passwords are never silently truncated.
 */
export function PasswordField({ label, error, hint, ref, className, ...props }: FieldProps) {
  const id = useId();
  const errId = `${id}-erro`;
  const [shown, setShown] = useState(false);

  useEffect(() => {
    const input = ref.current;
    const form = input?.form;
    if (!input) return;
    const hide = () => {
      input.type = 'password';
      setShown(false);
    };
    form?.addEventListener('submit', hide, true);
    return () => {
      form?.removeEventListener('submit', hide, true);
      input.type = 'password';
    };
  }, [ref]);

  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      <label htmlFor={id} className="font-semibold">
        {label}
      </label>
      <div className="relative">
        <input
          ref={ref}
          id={id}
          type={shown ? 'text' : 'password'}
          {...noAutoFix}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy(id, error, hint)}
          className={cn(inputClass, 'pr-12')}
          {...props}
        />
        <button
          type="button"
          aria-label={t('auth.password.show')}
          aria-pressed={shown}
          aria-controls={id}
          onClick={() => {
            setShown((s) => !s);
          }}
          className="absolute inset-y-0 right-0 flex min-h-11 min-w-11 items-center justify-center rounded-input text-ink-muted"
        >
          {shown ? (
            <EyeOff aria-hidden="true" className="size-5" />
          ) : (
            <Eye aria-hidden="true" className="size-5" />
          )}
        </button>
      </div>
      <FieldHint id={id} hint={hint} />
      <FieldError id={errId} error={error} />
    </div>
  );
}
