import { Check } from 'lucide-react';
import type { InputHTMLAttributes } from 'react';
import { cn } from '@/lib/utils';

/**
 * A native checkbox or radio inside a chip label (spec 029c). The input stays focusable and in the
 * accessibility tree (visually hidden only, never `display:none`); the chip shows the focus ring and
 * a check icon plus a filled style when checked, so state is never colour alone (DR-15). 44 px tall.
 */
export function ChoiceChip({
  label,
  className,
  ...input
}: { label: string } & Omit<InputHTMLAttributes<HTMLInputElement>, 'className' | 'children'> & {
    className?: string;
  }) {
  return (
    <label
      className={cn(
        'relative inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center gap-1.5 rounded-input border border-line bg-surface px-3 py-2 font-semibold text-ink',
        'has-[[aria-disabled=true]]:cursor-not-allowed has-[[aria-disabled=true]]:border-dashed',
        'has-[:checked]:border-primary has-[:checked]:bg-primary has-[:checked]:text-on-primary',
        'has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-primary',
        className,
      )}
    >
      <input {...input} className="peer absolute inset-0 size-full cursor-pointer opacity-0" />
      <Check aria-hidden="true" className="hidden size-4 shrink-0 peer-checked:block" />
      <span>{label}</span>
    </label>
  );
}
