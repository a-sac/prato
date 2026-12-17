import { Link } from '@tanstack/react-router';
import { CalendarDays, ShoppingBasket, Sun, User } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { t } from '@/i18n';
import type { MessageKey } from '@/i18n';

export const navItems: {
  to: '/hoje' | '/semana' | '/compras' | '/eu';
  labelKey: MessageKey;
  Icon: LucideIcon;
}[] = [
  { to: '/hoje', labelKey: 'nav.today', Icon: Sun },
  { to: '/semana', labelKey: 'nav.week', Icon: CalendarDays },
  { to: '/compras', labelKey: 'nav.shopping', Icon: ShoppingBasket },
  { to: '/eu', labelKey: 'nav.me', Icon: User },
];

export function BottomNav() {
  return (
    <nav
      aria-label={t('nav.label')}
      className="fixed inset-x-0 bottom-0 border-t border-line bg-surface pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]"
    >
      <div className="grid h-[var(--prato-nav-h)] grid-cols-4">
        {navItems.map(({ to, labelKey, Icon }) => (
          <Link
            key={to}
            to={to}
            className="flex min-h-11 py-2 min-w-11 flex-col items-center justify-center gap-0.5"
            activeProps={{ className: 'text-primary font-semibold' }}
            inactiveProps={{ className: 'text-ink-muted' }}
          >
            <Icon aria-hidden="true" className="size-6" />
            <span className="prato-nav-label">{t(labelKey)}</span>
          </Link>
        ))}
      </div>
    </nav>
  );
}
