/**
 * Button classes shared by the alert dialog and the screens that use it. Kept apart from
 * `alert-dialog.tsx` so importing a class never pulls React Aria into the entry chunk: the dialog
 * itself is loaded lazily (ADR-063, 012e notes).
 */
import { cn } from '@/lib/utils';

const buttonBase =
  'flex min-h-11 min-w-11 items-center justify-center rounded-input px-4 font-semibold outline-none data-[focus-visible]:ring-2 data-[focus-visible]:ring-primary data-[focus-visible]:ring-offset-2';

export const neutralButtonClass = cn(buttonBase, 'border border-line bg-surface text-ink');
export const primaryButtonClass = cn(buttonBase, 'bg-primary text-on-primary');
