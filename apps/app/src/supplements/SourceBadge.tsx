import type { SupplementSource } from '@prato/domain';
import { t } from '@/i18n';

/** Neutral badge (never a warning colour): who indicated the supplement. */
export function SourceBadge({ source }: { source: SupplementSource }) {
  return (
    <span className="inline-block rounded-input border border-line bg-surface px-2 py-0.5 text-sm text-ink-muted">
      {t(`screens.supplements.badge.${source}`)}
    </span>
  );
}
