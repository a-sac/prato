/**
 * Button classes shared by the alert dialog and the screens that use it. Kept apart from
 * `alert-dialog.tsx` so importing a class never pulls React Aria into the entry chunk: the dialog
 * itself is loaded lazily (ADR-063, 012e notes).
 */
import { cn } from '@/lib/utils';

/**
 * React Aria buttons only: `outline-none` plus a ring on `data-[focus-visible]`, which React Aria
 * sets. A native `<button>` never gets that attribute, so these must not be used on one.
 */
const ariaButtonBase =
  'flex min-h-11 min-w-11 items-center justify-center rounded-input px-4 font-semibold outline-none data-[focus-visible]:ring-2 data-[focus-visible]:ring-primary data-[focus-visible]:ring-offset-2';

export const neutralButtonClass = cn(ariaButtonBase, 'border border-line bg-surface text-ink');
export const primaryButtonClass = cn(ariaButtonBase, 'bg-primary text-on-primary');

/**
 * Neutral look for the native `Button` from `components/form`. No `outline-none`, so the global
 * `:focus-visible` outline in `index.css` stays visible for keyboard users.
 */
export const nativeNeutralButtonClass = 'border border-line bg-surface text-ink';
