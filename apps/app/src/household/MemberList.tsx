import { t } from '@/i18n';
import type { HouseholdMember } from './api.ts';

/**
 * The household's members (spec 012e AC10): display names only, never an email (ADR-031). Names
 * wrap and are never truncated.
 */
export function MemberList({ members }: { members: readonly HouseholdMember[] }) {
  return (
    <ul aria-label={t('screens.household.home.members')} className="flex flex-col gap-2">
      {members.map((m) => (
        <li
          key={m.id}
          className="flex min-h-11 flex-col justify-center rounded-input border border-line bg-surface px-3 py-2"
        >
          <p className="font-semibold [overflow-wrap:anywhere]">
            {m.displayName}
            {m.isSelf ? (
              <span className="font-normal text-ink-muted">
                {' '}
                {t('screens.household.home.self')}
              </span>
            ) : null}
          </p>
          {m.role === 'owner' ? (
            <p className="text-sm text-ink-muted">{t('screens.household.home.owner')}</p>
          ) : null}
        </li>
      ))}
    </ul>
  );
}
