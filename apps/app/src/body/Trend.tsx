import { t } from '@/i18n';
import type { BodyEntry } from './api';
import { decimal } from './issues';

const W = 300;
const H = 90;
const PAD = 8;

const dateFormat = new Intl.DateTimeFormat('pt-PT', { timeZone: 'UTC', dateStyle: 'medium' });
export const shortDate = (iso: string) => dateFormat.format(Date.parse(`${iso}T12:00:00Z`));

/**
 * A plain weight line (spec 025b2). One neutral ink colour: no up/down colours, no goal line, no
 * streaks (safety 6-7). The entry list below is the accessible data; this is described in words.
 */
export function Trend({ entries }: { entries: readonly BodyEntry[] }) {
  const points = entries
    .filter((e): e is BodyEntry & { weightKg: number } => e.weightKg !== null)
    .map((e) => ({ date: e.date, kg: e.weightKg }))
    .sort((a, b) => a.date.localeCompare(b.date));
  if (points.length < 2) return null;
  const kgs = points.map((p) => p.kg);
  const min = Math.min(...kgs);
  const max = Math.max(...kgs);
  const span = max - min || 1;
  const first = points[0];
  const last = points[points.length - 1];
  if (!first || !last) return null;
  const t0 = Date.parse(first.date);
  const t1 = Date.parse(last.date) - t0 || 1;
  const xy = points.map((p) => {
    const x = PAD + ((Date.parse(p.date) - t0) / t1) * (W - 2 * PAD);
    const y = H - PAD - ((p.kg - min) / span) * (H - 2 * PAD);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  return (
    <section aria-labelledby="medicoes-tendencia" className="flex flex-col gap-2">
      <h2 id="medicoes-tendencia" className="text-xl">
        {t('screens.body.measurements.trend.title')}
      </h2>
      <svg
        viewBox={`0 0 ${String(W)} ${String(H)}`}
        role="img"
        aria-label={t('screens.body.measurements.trend.label', {
          count: points.length,
          from: shortDate(first.date),
          to: shortDate(last.date),
          min: decimal(min),
          max: decimal(max),
        })}
        className="w-full rounded-input border border-line bg-surface text-ink"
      >
        <polyline
          points={xy.join(' ')}
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinejoin="round"
        />
        {xy.map((pt) => {
          const [cx, cy] = pt.split(',');
          return <circle key={pt} cx={cx} cy={cy} r="2.5" fill="currentColor" />;
        })}
      </svg>
      <p className="text-sm text-ink-muted">{t('screens.body.measurements.trend.note')}</p>
    </section>
  );
}
