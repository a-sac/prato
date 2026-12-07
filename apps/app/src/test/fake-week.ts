import { vi } from 'vitest';
import type { WeekApi, WeekCell, WeekResult, WeekView } from '@/week/api';

/** Synthetic week in the shape of 033b's `GET /api/weeks/:start` (never real data). */
export function weekFor(start: string, patch: Partial<WeekView> = {}): WeekView {
  const day = (n: number) => {
    const d = new Date(Date.parse(`${start}T00:00:00Z`) + n * 86_400_000);
    return d.toISOString().slice(0, 10);
  };
  const shared = (date: string, meal: 'lunch' | 'dinner', recipeId: string): WeekCell => ({
    key: `${date}:${meal}:shared:all`,
    date,
    meal,
    kind: 'shared',
    eaters: ['p-a', 'p-b'],
    recipeId,
    leftoverOf: null,
    cooksFor: [`${date}:${meal}:shared:all`],
    why: ['known'],
  });
  return {
    start,
    rev: 1,
    status: 'proposta',
    members: [
      { id: 'p-a', displayName: 'Ana', isSelf: true, approved: false },
      { id: 'p-b', displayName: 'Rui', isSelf: false, approved: false },
    ],
    listReady: false,
    drift: false,
    relaxed: false,
    recipes: {
      'r-001': { name: 'Feijoada teste', totalMinutes: 90 },
      'r-002': { name: 'Sopa simples', totalMinutes: 30 },
    },
    meals: [
      { ...shared(day(0), 'lunch', 'r-001'), why: ['known', 'new'] },
      { ...shared(day(0), 'dinner', 'r-002'), why: ['known', 'quick'] },
      {
        key: `${day(1)}:lunch:lunchbox:p-b`,
        date: day(1),
        meal: 'lunch',
        kind: 'lunchbox',
        eaters: ['p-b'],
        recipeId: null,
        leftoverOf: null,
        cooksFor: [],
        why: [],
      },
      {
        key: `${day(1)}:lunch:individual:p-a`,
        date: day(1),
        meal: 'lunch',
        kind: 'individual',
        eaters: ['p-a'],
        recipeId: 'r-002',
        leftoverOf: null,
        cooksFor: [],
        why: ['known'],
      },
      { ...shared(day(1), 'dinner', 'r-001'), unfilled: 'noCookTime', recipeId: null, why: [] },
    ],
    mine: {
      meals: [
        {
          key: `${day(0)}:breakfast:p-a`,
          date: day(0),
          slot: 'breakfast',
          recipeId: null,
          foodIds: [],
          unfilled: 'noEligibleRecipe',
        },
        {
          key: `${day(0)}:afternoonSnack:p-a`,
          date: day(0),
          slot: 'afternoonSnack',
          recipeId: 'r-002',
          foodIds: [],
        },
      ],
    },
    ...patch,
  };
}

/**
 * Fake `WeekApi`: `weeks` maps a start to its stored week (absent = no week). `generate` stores a
 * fresh proposal (rev + 1), `approve` toggles the caller's approval.
 */
export function fakeWeek(
  weeks: Record<string, WeekView | null> = {},
  opts: { generate?: () => WeekResult | undefined } = {},
) {
  const get = vi.fn<WeekApi['get']>((start) =>
    Promise.resolve(structuredClone(weeks[start] ?? null)),
  );
  const generate = vi.fn<WeekApi['generate']>((start, rev) => {
    const forced = opts.generate?.();
    if (forced) return Promise.resolve(forced);
    const prev = weeks[start];
    if ((prev?.rev ?? null) !== rev) {
      return Promise.resolve({ ok: false, error: { status: 409, code: 'WEEK_STALE' } });
    }
    const week = weekFor(start, { rev: (prev?.rev ?? 0) + 1 });
    weeks[start] = week;
    return Promise.resolve({ ok: true, week: structuredClone(week) });
  });
  const approve = vi.fn<WeekApi['approve']>((start, rev, approved) => {
    const prev = weeks[start];
    if (!prev)
      return Promise.resolve({ ok: false, error: { status: 404, code: 'WEEK_NOT_FOUND' } });
    if (prev.rev !== rev) {
      return Promise.resolve({ ok: false, error: { status: 409, code: 'WEEK_STALE' } });
    }
    const members = prev.members.map((m) => (m.isSelf ? { ...m, approved } : m));
    const all = members.every((m) => m.approved);
    const week: WeekView = {
      ...prev,
      rev: prev.rev + 1,
      members,
      status: all ? 'aprovada' : prev.status,
      listReady: all || prev.status === 'aprovada',
    };
    weeks[start] = week;
    return Promise.resolve({ ok: true, week: structuredClone(week) });
  });
  return { get, generate, approve, weeks } satisfies WeekApi & { weeks: typeof weeks };
}
