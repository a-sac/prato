import { NoticeBox } from '@/components/notice';
import { t } from '@/i18n';
import type { WeekView } from './api.ts';

/** Status of the week and whose approval is missing; always inside a `role="status"` region. */
export function ProposalBanner({ week }: { week: WeekView }) {
  const self = week.members.find((m) => m.isSelf);
  const waiting = week.members.filter((m) => !m.approved);
  if (week.status === 'aprovada') {
    return (
      <NoticeBox tone="success">
        <p className="font-semibold">{t('screens.week.approved')}</p>
        <p>{t('screens.week.approvedHint')}</p>
      </NoticeBox>
    );
  }
  const ideas = new Set(
    week.meals.flatMap((m) =>
      m.recipeId !== null && week.recipes[m.recipeId]?.bankId !== undefined ? [m.recipeId] : [],
    ),
  ).size;
  return (
    <NoticeBox tone="info">
      <p className="font-semibold">{t('screens.week.proposal')}</p>
      <p>{t('screens.week.proposalHint')}</p>
      {!self?.approved && ideas > 0 ? (
        <p>
          {t(ideas === 1 ? 'screens.week.ideas.hint.one' : 'screens.week.ideas.hint.other', {
            n: ideas,
          })}
        </p>
      ) : null}
      {self?.approved ? (
        <>
          <p>{t('screens.week.approvedSelf')}</p>
          {waiting.map((m) => (
            <p key={m.id}>{t('screens.week.waitingFor', { name: m.displayName })}</p>
          ))}
        </>
      ) : null}
    </NoticeBox>
  );
}
