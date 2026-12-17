import { vi } from 'vitest';
import {
  estimateTargets,
  localIsoDate,
  reviewSnapshot,
  validateEstimateProfile,
  validateMeasurement,
} from '@prato/domain';
import type { IsoDate, ReviewSnapshot } from '@prato/domain';
import type {
  ApiIssue,
  BodyApi,
  BodyEntry,
  BodyProfile,
  EstimateView,
  PlanTargetsView,
  WriteResult,
} from '@/body/api';
import { MEASUREMENTS_PAGE } from '@/body/api';

export const fakeProfile = (over: Partial<BodyProfile> = {}): BodyProfile => ({
  sex: 'male',
  birthYear: 1990,
  heightCm: 180,
  dailyActivity: 'seated',
  trainingDay: [{ kind: 'crossfit', minutes: 60, intensity: 'vigorous' }],
  trainingDaysPerWeek: 4,
  goal: null,
  sportContext: null,
  ...over,
});

const bad = (issues: readonly ApiIssue[]): WriteResult => ({
  ok: false,
  error: { status: 400 },
  issues: [...issues],
});

/** In-memory `BodyApi` that uses the real (pure) domain for validation and estimates. */
export function fakeBody(
  initial: {
    entries?: BodyEntry[];
    profile?: BodyProfile | null;
    targets?: PlanTargetsView;
  } = {},
) {
  let entries = [...(initial.entries ?? [])];
  let profile: BodyProfile | null = initial.profile ?? null;
  let review: ReviewSnapshot | null = null;
  const today = (): IsoDate => localIsoDate(Date.now(), 'Europe/Lisbon');
  const sorted = () => [...entries].sort((a, b) => b.date.localeCompare(a.date));

  function view(): EstimateView {
    const r = estimateTargets({
      profile,
      entries: entries.flatMap((e) => ({
        date: e.date,
        ...(e.weightKg !== null ? { weightKg: e.weightKg } : {}),
        ...(e.bodyFatPct !== null ? { bodyFatPct: e.bodyFatPct } : {}),
        ...(e.waistCm !== null ? { waistCm: e.waistCm } : {}),
      })),
      review,
      today: today(),
    });
    if (r.ok) return { status: 'ok', estimate: r.value };
    if (r.error === 'needsInput') {
      return {
        status: 'needsInput',
        missing: (r.issues ?? []).flatMap((i) =>
          i.path === 'profile' || i.path === 'weight' ? [i.path] : [],
        ),
      };
    }
    return { status: 'unavailable' };
  }

  // Pages like the server: newest first, `MEASUREMENTS_PAGE` at a time, strictly before `before`.
  const list = vi.fn<BodyApi['list']>((before) =>
    Promise.resolve(
      sorted()
        .filter((e) => before === undefined || e.date < before)
        .slice(0, MEASUREMENTS_PAGE)
        .map((e) => ({ ...e })),
    ),
  );
  const get = vi.fn<BodyApi['get']>((date) => {
    const e = entries.find((x) => x.date === date);
    return Promise.resolve(e ? { ...e } : null);
  });
  const getTargets = vi.fn<BodyApi['getTargets']>(() =>
    Promise.resolve(initial.targets ?? { plan: false }),
  );
  const save = vi.fn<BodyApi['save']>((date, input) => {
    const r = validateMeasurement({ date: date, ...input }, today());
    if (!r.ok) return Promise.resolve(bad(r.issues ?? []));
    entries = entries.filter((e) => e.date !== date);
    entries.push({
      date,
      weightKg: input.weightKg ?? null,
      bodyFatPct: input.bodyFatPct ?? null,
      waistCm: input.waistCm ?? null,
    });
    return Promise.resolve({ ok: true });
  });
  const remove = vi.fn<BodyApi['remove']>((date) => {
    entries = entries.filter((e) => e.date !== date);
    return Promise.resolve({ ok: true });
  });
  const getProfile = vi.fn<BodyApi['getProfile']>(() => Promise.resolve(profile && { ...profile }));
  const saveProfile = vi.fn<BodyApi['saveProfile']>((p) => {
    const r = validateEstimateProfile(p, today());
    if (!r.ok) return Promise.resolve(bad(r.issues ?? []));
    profile = { ...p };
    review = null;
    return Promise.resolve({ ok: true });
  });
  const getEstimate = vi.fn<BodyApi['getEstimate']>(() => Promise.resolve(view()));
  const setReview = vi.fn<BodyApi['setReview']>((confirmed) => {
    const v = view();
    review = confirmed && v.status === 'ok' ? reviewSnapshot(v.estimate) : null;
    return Promise.resolve({ ok: true });
  });

  return {
    list,
    get,
    save,
    remove,
    getProfile,
    saveProfile,
    getEstimate,
    getTargets,
    setReview,
  } satisfies BodyApi;
}
