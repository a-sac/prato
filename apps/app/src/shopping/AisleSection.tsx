import type { ListItem } from '@prato/domain';
import { useId } from 'react';
import type { ReactNode } from 'react';
import { ListRow } from './ListRow';

/** A titled group of rows (an aisle, "Verificar em casa" or "No carrinho"). */
export function AisleSection({
  title,
  hint,
  items,
  recipes,
  onToggle,
  action,
}: {
  title: string;
  hint?: string;
  items: readonly ListItem[];
  recipes: Readonly<Record<string, string>>;
  onToggle: (item: ListItem) => void;
  action?: ReactNode;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <h2 id={id} className="text-lg">
          {title}
        </h2>
        {action}
      </div>
      {hint ? <p className="text-sm text-ink-muted">{hint}</p> : null}
      <ul className="flex flex-col gap-2">
        {items.map((i) => (
          <ListRow key={i.id} item={i} recipes={recipes} onToggle={onToggle} />
        ))}
      </ul>
    </section>
  );
}
