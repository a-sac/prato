import type { Product } from '@prato/domain';
import { Sprout } from 'lucide-react';
import { useId } from 'react';
import { t, type MessageKey } from '@/i18n';

const s = (key: string, vars?: Record<string, string | number>) =>
  t(`screens.shopping.seasonal.${key}` as MessageKey, vars);

/** Spec 047b: one gentle in-season idea. A plain surface, not a notice: it is not feedback. */
export function SeasonalCard({
  phrase,
  product,
  onAdd,
  onDismiss,
}: {
  phrase: string;
  product: Product;
  onAdd: () => void;
  onDismiss: () => void;
}) {
  const id = useId();
  const btn = 'flex min-h-11 items-center justify-center rounded-input px-4 font-semibold';
  return (
    <section
      aria-labelledby={id}
      className="flex flex-col gap-2 rounded-input border border-line bg-surface p-3"
    >
      <h2 id={id} className="flex items-center gap-2 font-semibold">
        <Sprout aria-hidden="true" className="size-5 shrink-0 text-ink-muted" />
        {s('title')}
      </h2>
      <p>{s('prompt', { phrase })}</p>
      <p className="text-ink-muted">{s('why')}</p>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          aria-label={s('addNamed', { name: product.name })}
          onClick={onAdd}
          className={`${btn} bg-primary text-on-primary`}
        >
          {s('add')}
        </button>
        <button
          type="button"
          onClick={onDismiss}
          className={`${btn} border border-line bg-surface text-ink`}
        >
          {s('dismiss')}
        </button>
      </div>
    </section>
  );
}
