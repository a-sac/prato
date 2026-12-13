/**
 * One line of the shared list (spec 042d, DR-50/51): the whole row is the native checkbox's label,
 * name and quantity are bold, badges say where the line comes from. Checked rows show a tick and a
 * strikethrough, never colour alone.
 */
import type { ListItem } from '@prato/domain';
import { Check } from 'lucide-react';
import { t, type MessageKey } from '@/i18n';
import { cn } from '@/lib/utils';
import { formatQty } from '@/recipes/format';

const s = (key: string, vars?: Record<string, string | number>) =>
  t(`screens.shopping.${key}` as MessageKey, vars);

export function quantityLabel(item: ListItem): string {
  const parts =
    item.packs.length > 0
      ? item.packs.map((p) => s('packs', { count: p.count, size: formatQty(p.size, item.unit) }))
      : item.qty !== null
        ? [formatQty(item.qty, item.unit)]
        : [];
  if (parts.length === 0) return '';
  const text = parts.join(' + ');
  return item.cooked ? `${text} ${s('cooked')}` : text;
}

function badgesOf(item: ListItem, recipes: Readonly<Record<string, string>>): string[] {
  const out: string[] = [];
  const names = item.uses.map((id) => recipes[id]).filter((n): n is string => n !== undefined);
  const [first] = names;
  if (first !== undefined) {
    out.push(
      names.length > 1
        ? s('forRecipeMore', { recipe: first, n: names.length - 1 })
        : s('forRecipe', { recipe: first }),
    );
  } else if (item.origins.includes('meal')) out.push(s('fromMeals'));
  if (item.origins.includes('recurring')) out.push(s('recurringBadge'));
  if (item.origins.includes('manual')) out.push(s('manual'));
  return out;
}

export function ListRow({
  item,
  recipes,
  onToggle,
  selection,
}: {
  item: ListItem;
  recipes: Readonly<Record<string, string>>;
  onToggle: (item: ListItem) => void;
  /** Selection mode (042e): the box selects the row instead of checking it off. */
  selection?: { selected: boolean; onSelect: (item: ListItem) => void } | undefined;
}) {
  const qty = quantityLabel(item);
  const badges = badgesOf(item, recipes);
  return (
    <li>
      <label
        className={cn(
          'flex min-h-11 cursor-pointer items-start gap-3 rounded-input border border-line bg-surface px-3 py-2',
          item.checked && 'bg-surface-2',
        )}
      >
        <input
          type="checkbox"
          checked={selection ? selection.selected : item.checked}
          aria-label={selection ? s('selectItem', { name: item.name }) : undefined}
          onChange={() => {
            if (selection) selection.onSelect(item);
            else onToggle(item);
          }}
          className="mt-0.5 size-6 shrink-0 accent-primary"
        />
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className={cn('font-bold break-words', item.checked && 'line-through')}>
            {item.checked ? <Check aria-hidden="true" className="mr-1 inline size-4" /> : null}
            {item.name}
            {qty ? ` · ${qty}` : ''}
          </span>
          {badges.length > 0 ? (
            <span className="flex flex-wrap gap-1.5 text-sm text-ink-muted">
              {badges.map((b) => (
                <span key={b} className="rounded-full border border-line px-2 py-0.5">
                  {b}
                </span>
              ))}
            </span>
          ) : null}
        </span>
      </label>
    </li>
  );
}
