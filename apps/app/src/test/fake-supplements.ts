import { vi } from 'vitest';
import type { SupplementSource, SupplementSpec, TodayEntry } from '@prato/domain';
import type { SupplementItem, SupplementsApi, TodayView } from '@/supplements/api';

export const FAKE_TODAY = '2026-12-02';

export function fakeItem(
  id: string,
  name: string,
  source: SupplementSource = 'self',
  over: Partial<SupplementSpec> = {},
  stoppedOn: string | null = null,
): SupplementItem {
  return {
    id,
    spec: { name, timing: { at: 'wakeUp' }, frequency: { kind: 'daily' }, ...over },
    source,
    prescribed: source !== 'self',
    stoppedOn,
    review: { categories: [], conflicts: [] },
  };
}

/**
 * In-memory `SupplementsApi`. `today()` is derived from the stored items (daily and weekday-free
 * rules only: every active item is "due", asNeeded/conditional by frequency) and the logs.
 */
export function fakeSupplements(initial: SupplementItem[] = []) {
  const items = [...initial];
  const logs = new Map<string, 'taken' | 'skipped'>();
  let seq = 0;

  const entries = (): TodayEntry[] =>
    items
      .filter((i) => i.stoppedOn === null || logs.has(i.id))
      .map((i) => ({
        id: i.id,
        name: i.spec.name,
        dose: i.spec.dose ?? null,
        timing: i.spec.timing,
        source: i.source,
        group:
          i.spec.frequency.kind === 'asNeeded'
            ? 'asNeeded'
            : i.spec.frequency.kind === 'trainingDays' || i.spec.frequency.kind === 'restDays'
              ? 'conditional'
              : 'due',
        status: logs.get(i.id) ?? null,
      }));

  const list = vi.fn<SupplementsApi['list']>(() => Promise.resolve(items.map((i) => ({ ...i }))));
  const today = vi.fn<SupplementsApi['today']>(() =>
    Promise.resolve<TodayView>({ date: FAKE_TODAY, entries: entries() }),
  );
  const create = vi.fn<SupplementsApi['create']>((spec, source) => {
    const item: SupplementItem = {
      id: `s-${String(++seq)}`,
      spec,
      source,
      prescribed: source !== 'self',
      stoppedOn: null,
      review: { categories: [], conflicts: [] },
    };
    items.push(item);
    return Promise.resolve({ ok: true, item });
  });
  const update = vi.fn<SupplementsApi['update']>((id, spec, source, stoppedOn) => {
    const i = items.findIndex((x) => x.id === id);
    if (i < 0) return Promise.resolve({ ok: false, error: { status: 404 }, issues: [] });
    const item: SupplementItem = {
      id,
      spec,
      source,
      prescribed: source !== 'self',
      stoppedOn,
      review: items[i]?.review ?? { categories: [], conflicts: [] },
    };
    items[i] = item;
    return Promise.resolve({ ok: true, item });
  });
  const remove = vi.fn<SupplementsApi['remove']>((id) => {
    const i = items.findIndex((x) => x.id === id);
    if (i >= 0) items.splice(i, 1);
    logs.delete(id);
    return Promise.resolve({ ok: true });
  });
  const setLog = vi.fn<SupplementsApi['setLog']>((id, _date, status) => {
    if (status === null) logs.delete(id);
    else logs.set(id, status);
    return Promise.resolve({ ok: true });
  });
  return { list, today, create, update, remove, setLog, items, logs } satisfies SupplementsApi & {
    items: SupplementItem[];
    logs: Map<string, 'taken' | 'skipped'>;
  };
}
