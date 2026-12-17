import { vi } from 'vitest';
import type {
  OptionsResult,
  SampleBody,
  SampleWeek,
  WeekApi,
  WeekCell,
  WeekResult,
  WeekView,
} from '@/week/api';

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
    carryDrift: false,
    relaxed: false,
    recipes: {
      'r-001': { name: 'Feijoada teste', totalMinutes: 90 },
      'r-002': { name: 'Sopa simples', totalMinutes: 30 },
    },
    guests: [],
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
      adapted: [],
      fits: {},
    },
    ...patch,
  };
}

/** Synthetic sample week (028g): two shared meals on Monday, an empty Tuesday, one Wednesday dinner without a suggestion. */
export function fakeSample(patch: Partial<SampleWeek> = {}): SampleWeek {
  const start = '2026-03-09';
  const day = (n: number) =>
    new Date(Date.parse(`${start}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
  return {
    start,
    people: 2,
    days: Array.from({ length: 7 }, (_, i) => ({
      date: day(i),
      meals:
        i === 0
          ? [
              { meal: 'lunch' as const, name: 'Feijoada teste' },
              { meal: 'dinner' as const, name: 'Sopa simples' },
            ]
          : i === 2
            ? [{ meal: 'dinner' as const, name: null }]
            : [],
    })),
    known: 1,
    new: 1,
    ...patch,
  };
}

/** Swap options of the fake: every recipe of the week's `recipes` except the current one. */
export const FAKE_OPTION = { id: 'r-003', name: 'Arroz de pato teste', totalMinutes: 40 };

/**
 * Fake `WeekApi`: `weeks` maps a start to its stored week (absent = no week). `generate` stores a
 * fresh proposal (rev + 1), `approve` toggles the caller's approval, `swap` puts an offered recipe
 * on a cell or own personal meal (rev + 1 for cells only, like the server).
 */
export function fakeWeek(
  weeks: Record<string, WeekView | null> = {},
  opts: {
    generate?: () => WeekResult | undefined;
    options?: () => OptionsResult | undefined;
    swap?: () => WeekResult | undefined;
    sample?: () => SampleBody;
  } = {},
) {
  const sample = vi.fn<WeekApi['sample']>(() =>
    Promise.resolve(structuredClone(opts.sample?.() ?? fakeSample())),
  );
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
  const offered = (week: WeekView, key: string) => {
    const current =
      week.meals.find((m) => m.key === key)?.recipeId ??
      week.mine.meals.find((m) => m.key === key)?.recipeId ??
      null;
    const all = [...Object.entries(week.recipes).map(([id, r]) => ({ id, ...r })), FAKE_OPTION];
    return all.filter((o) => o.id !== current);
  };
  const options = vi.fn<WeekApi['options']>((start, key) => {
    const forced = opts.options?.();
    if (forced) return Promise.resolve(forced);
    const prev = weeks[start];
    if (!prev)
      return Promise.resolve({ ok: false, error: { status: 404, code: 'WEEK_NOT_FOUND' } });
    return Promise.resolve({ ok: true, options: offered(prev, key) });
  });
  const swap = vi.fn<WeekApi['swap']>((start, key, recipeId, rev) => {
    const forced = opts.swap?.();
    if (forced) return Promise.resolve(forced);
    const prev = weeks[start];
    if (!prev)
      return Promise.resolve({ ok: false, error: { status: 404, code: 'WEEK_NOT_FOUND' } });
    if (prev.rev !== rev)
      return Promise.resolve({ ok: false, error: { status: 409, code: 'WEEK_STALE' } });
    const option = offered(prev, key).find((o) => o.id === recipeId);
    if (!option)
      return Promise.resolve({ ok: false, error: { status: 409, code: 'NOT_AN_OPTION' } });
    const cell = prev.meals.find((m) => m.key === key);
    const personal = prev.mine.meals.find((m) => m.key === key);
    // Like the server: undo only where re-picking restores the meal (not a leftover, not a
    // personal meal measured against a plan) and the previous dish is still an option.
    const previous = cell ? cell.recipeId : (personal?.recipeId ?? null);
    const undo = previous !== null && (cell ? cell.leftoverOf === null : !(key in prev.mine.fits));
    const week: WeekView = {
      ...prev,
      rev: cell ? prev.rev + 1 : prev.rev,
      recipes: {
        ...prev.recipes,
        [option.id]: { name: option.name, totalMinutes: option.totalMinutes },
      },
      meals: prev.meals.map((m): WeekCell => {
        if (m.key !== key) return m;
        const next: WeekCell = { ...m, recipeId, why: ['known'] };
        delete next.unfilled;
        return next;
      }),
      mine: {
        ...prev.mine,
        meals: prev.mine.meals.map((m) => {
          if (m.key !== key) return m;
          const next = { ...m, recipeId };
          delete next.unfilled;
          return next;
        }),
      },
    };
    weeks[start] = week;
    const listed = undo && (opts.options?.() ?? { ok: true, options: offered(week, key) });
    return Promise.resolve({
      ok: true,
      week: structuredClone(week),
      undo: listed !== false && listed.ok && listed.options.some((o) => o.id === previous),
    });
  });
  const setGuests = vi.fn<WeekApi['setGuests']>((start, key, guests, rev) => {
    const prev = weeks[start];
    if (!prev)
      return Promise.resolve({ ok: false, error: { status: 404, code: 'WEEK_NOT_FOUND' } });
    if (prev.rev !== rev)
      return Promise.resolve({ ok: false, error: { status: 409, code: 'WEEK_STALE' } });
    const cell = prev.meals.find((m) => m.key === key);
    if (!cell)
      return Promise.resolve({ ok: false, error: { status: 404, code: 'MEAL_NOT_FOUND' } });
    const others = prev.guests.filter((g) => g.date !== cell.date || g.meal !== cell.meal);
    const week: WeekView = {
      ...prev,
      rev: prev.rev + 1,
      guests: guests ? [...others, { date: cell.date, meal: cell.meal, ...guests }] : others,
    };
    weeks[start] = week;
    return Promise.resolve({ ok: true, week: structuredClone(week) });
  });
  return { sample, get, generate, approve, options, swap, setGuests, weeks } satisfies WeekApi & {
    weeks: typeof weeks;
  };
}
