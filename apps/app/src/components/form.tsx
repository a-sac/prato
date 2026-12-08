/**
 * Hand-written form primitives with shadcn names and shape (no cva/radix; ADR-053). Tokens only:
 * `rounded-input`, `border-line`, `bg-surface`, `min-h-11` (44px).
 */
import { CircleAlert, Eye, EyeOff } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import type {
  ComponentProps,
  InputHTMLAttributes,
  ReactNode,
  Ref,
  RefObject,
  SelectHTMLAttributes,
  TextareaHTMLAttributes,
} from 'react';
import { t } from '@/i18n';
import { cn } from '@/lib/utils';

export function Button({ className, type = 'button', ...props }: ComponentProps<'button'>) {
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
  ref?: Ref<HTMLInputElement>;
};

/** `aria-describedby`: the error first (what to fix), then the hint. */
export function describedBy(id: string, error?: string, hint?: string): string | undefined {
  const ids = [error ? `${id}-erro` : '', hint ? `${id}-dica` : ''].filter(Boolean);
  return ids.length ? ids.join(' ') : undefined;
}

export function FieldHint({ id, hint }: { id: string; hint?: string | undefined }) {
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

export function FieldError({ id, error }: { id: string; error?: string | undefined }) {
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
}: FieldProps & { type?: 'text' | 'email' | 'url' | 'date' }) {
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

export function TextAreaField({
  label,
  error,
  hint,
  ref,
  className,
  ...props
}: Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'id'> & {
  label: string;
  error?: string | undefined;
  hint?: string | undefined;
  ref?: Ref<HTMLTextAreaElement>;
}) {
  const id = useId();
  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      <label htmlFor={id} className="font-semibold">
        {label}
      </label>
      <textarea
        ref={ref}
        id={id}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy(id, error, hint)}
        className={cn(inputClass, 'py-2')}
        {...props}
      />
      <FieldHint id={id} hint={hint} />
      <FieldError id={`${id}-erro`} error={error} />
    </div>
  );
}

/** A native `<select>`; every option's text is already translated. */
export function SelectField({
  label,
  error,
  hint,
  ref,
  className,
  children,
  ...props
}: Omit<SelectHTMLAttributes<HTMLSelectElement>, 'id'> & {
  label: string;
  error?: string | undefined;
  hint?: string | undefined;
  ref?: Ref<HTMLSelectElement>;
}) {
  const id = useId();
  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      <label htmlFor={id} className="font-semibold">
        {label}
      </label>
      <select
        ref={ref}
        id={id}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy(id, error, hint)}
        className={inputClass}
        {...props}
      >
        {children}
      </select>
      <FieldHint id={id} hint={hint} />
      <FieldError id={`${id}-erro`} error={error} />
    </div>
  );
}

/** A `<fieldset>` whose legend names the group; the error is linked before the hint. */
export function FieldGroup({
  legend,
  error,
  hint,
  className,
  children,
}: {
  legend: string;
  error?: string | undefined;
  hint?: string | undefined;
  className?: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <fieldset
      aria-describedby={describedBy(id, error, hint)}
      className={cn('flex min-w-0 flex-col gap-1.5', className)}
    >
      <legend className="mb-1.5 font-semibold">{legend}</legend>
      <FieldHint id={id} hint={hint} />
      <FieldError id={`${id}-erro`} error={error} />
      {children}
    </fieldset>
  );
}

/**
 * Password input with a show/hide toggle. The toggle keeps value and focus, and the field is back
 * to `type="password"` on submit (synchronously, before the browser's password manager looks) and
 * on unmount. No `maxLength`: pasted passwords are never silently truncated.
 */
export function PasswordField({
  label,
  error,
  hint,
  ref,
  className,
  ...props
}: Omit<FieldProps, 'ref'> & { ref: RefObject<HTMLInputElement | null> }) {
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

declare module 'react' {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- declaration merging needs React's exact type parameter list
  interface InputHTMLAttributes<T> {
    /**
     * WebKit's native switch (DR-41). React 19 passes unknown attributes through, so `""` renders
     * `switch=""`; browsers without support show a checkbox (still `role="switch"`).
     */
    switch?: '' | undefined;
  }
}

/**
 * A native on/off switch (spec 012f AC17, DR-41): the whole row is the label (≥ 44 px), the name
 * labels the input and the description is linked by `aria-describedby`. While `pending` the input
 * is `aria-disabled` and a change is ignored (the controlled value stays).
 */
export function SwitchField({
  label,
  nameSuffix,
  description,
  checked,
  pending,
  onCheckedChange,
}: {
  label: string;
  /** Screen-reader-only text appended to the accessible name (e.g. which day and person). */
  nameSuffix?: string;
  description: string;
  checked: boolean;
  pending: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  const id = useId();
  return (
    <label
      htmlFor={id}
      className="flex min-h-11 cursor-pointer items-start gap-3 rounded-input py-2"
    >
      <span className="flex min-w-0 flex-1 flex-col">
        <span id={`${id}-nome`} className="font-semibold [overflow-wrap:anywhere]">
          {label}
        </span>
        {/* One hidden text node, so browsers don't pad the name with a space (an sr-only span is
            positioned, hence block-level, and accessible-name engines separate it). */}
        {nameSuffix ? (
          <span id={`${id}-nome-completo`} hidden>
            {`${label}${nameSuffix}`}
          </span>
        ) : null}
        <span id={`${id}-dica`} className="text-sm text-ink-muted">
          {description}
        </span>
      </span>
      <input
        id={id}
        type="checkbox"
        switch=""
        role="switch"
        checked={checked}
        aria-labelledby={nameSuffix ? `${id}-nome-completo` : `${id}-nome`}
        aria-describedby={`${id}-dica`}
        aria-disabled={pending || undefined}
        onChange={(e) => {
          if (!pending) onCheckedChange(e.target.checked);
        }}
        className="mt-1 size-6 shrink-0 accent-primary aria-disabled:opacity-70"
      />
    </label>
  );
}
