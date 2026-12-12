import { addDays, daysBetween, weekStart, type IsoDate } from '../dates';
import { SLOT_ORDER, type SlotKind } from '../plan-rules/types';
import { PLAN_FIT_BOUNDS as B } from './bounds';
import { energyGap, proteinGap } from './observe';
import type { LoggedWeek, Observation, PlanFitSignal, PlanFitStatus, Timeline } from './types';

export type DayClass = 'above' | 'clear' | 'band' | 'unknown';

/** `above` at ≥ 10 %, `clear` below 5 %, `band` in between, `unknown` without data. */
export function classifyGap(gap: number | null): DayClass {
  if (gap === null || !Number.isFinite(gap)) return 'unknown';
  if (gap + B.epsilon >= B.enterPct) return 'above';
  if (gap + B.epsilon < B.exitPct) return 'clear';
  return 'band';
}

export type WeekClass = 'high' | 'low' | 'band' | 'unknown';

/** A week counts only with at least `minLoggedPerWeek` logged meals for the slot. */
export function classifyWeek(w: LoggedWeek | undefined): WeekClass {
  if (!w || w.logged < B.minLoggedPerWeek) return 'unknown';
  const r = w.skipped / w.logged;
  if (r + B.epsilon >= B.slotEnter) return 'high';
  if (r + B.epsilon < B.slotExit) return 'low';
  return 'band';
}

interface State {
  readonly raised: boolean;
  readonly since: IsoDate | null;
  readonly up: number;
  readonly down: number;
}

const OFF: State = { raised: false, since: null, up: 0, down: 0 };

/**
 * Advances the hysteresis by a run of `n` identical days (or weeks) starting at `start`, each
 * `step` days apart. `enter` consecutive ups raise (since = the day it happens); `exit`
 * consecutive downs clear; `band` keeps the state and resets both runs; `unknown` turns it off.
 */
function advance(
  s: State,
  cls: 'up' | 'down' | 'band' | 'unknown',
  start: IsoDate,
  n: number,
  step: number,
  enter: number,
  exit: number,
): State {
  if (cls === 'unknown') return OFF;
  if (cls === 'band') return { ...s, up: 0, down: 0 };
  if (cls === 'up') {
    const up = s.up + n;
    if (!s.raised && up >= enter)
      return { raised: true, since: addDays(start, (enter - s.up - 1) * step), up, down: 0 };
    return { ...s, up, down: 0 };
  }
  const down = s.down + n;
  if (s.raised && down >= exit) return { ...OFF, down };
  return { ...s, up: 0, down };
}

/** Entries at or before `today`, strictly increasing (a malformed entry is skipped). */
export function usable(timeline: Timeline, today: IsoDate): Observation[] {
  const out: Observation[] = [];
  for (const o of timeline) {
    if (o.at > today) break;
    const prev = out[out.length - 1];
    if (!prev || prev.at < o.at) out.push(o);
  }
  return out;
}

/** The observation in force on `day` (each holds until the next). */
export function activeOn(obs: readonly Observation[], day: IsoDate): Observation | null {
  let found: Observation | null = null;
  for (const o of obs) {
    if (o.at > day) break;
    found = o;
  }
  return found;
}

const toDayCls = (c: DayClass): 'up' | 'down' | 'band' | 'unknown' =>
  c === 'above' ? 'up' : c === 'clear' ? 'down' : c;

function replayDays(obs: readonly Observation[], today: IsoDate, gapOf: typeof energyGap): State {
  let s = OFF;
  let version: number | null = null;
  obs.forEach((o, i) => {
    const next = obs[i + 1];
    const end = next ? next.at : addDays(today, 1);
    if (version !== null && o.plan.version !== version) s = OFF;
    version = o.plan.version;
    const cls = toDayCls(classifyGap(gapOf(o)));
    s = advance(s, cls, o.at, daysBetween(o.at, end), 1, B.enterDays, B.exitDays);
  });
  return s;
}

/** Valid logged weeks by `weekStart|slot`; the first entry wins, malformed ones are ignored. */
export function loggedIndex(logged: readonly LoggedWeek[]): Map<string, LoggedWeek> {
  const byKey = new Map<string, LoggedWeek>();
  for (const w of logged) {
    const ok =
      Number.isInteger(w.logged) &&
      Number.isInteger(w.skipped) &&
      w.skipped >= 0 &&
      w.skipped <= w.logged;
    const key = `${w.weekStart}|${w.slot}`;
    if (ok && !byKey.has(key)) byKey.set(key, w);
  }
  return byKey;
}

/**
 * The plan of the week starting `w` (on or after `first.at`): the version in force on its last
 * day, the slots present all week, and whether it counts. It counts only when all seven days are
 * under one observed version (lazy observations: each holds until the next one is seen).
 */
function weekPlan(
  obs: readonly Observation[],
  first: Observation,
  w: IsoDate,
): { version: number; slots: readonly SlotKind[]; counted: boolean } {
  const end = addDays(w, 6);
  let cur = first;
  let slots: readonly SlotKind[] = [];
  let counted = true;
  for (const o of obs) {
    if (o.at > end) break;
    if (o.at > w && o.plan.version !== cur.plan.version) counted = false;
    if (o.at <= w) slots = o.plan.slots;
    else slots = slots.filter((k) => o.plan.slots.includes(k));
    cur = o;
  }
  return { version: cur.plan.version, slots, counted };
}

function replayWeeks(
  obs: readonly Observation[],
  first: Observation,
  current: Observation,
  logged: readonly LoggedWeek[],
  today: IsoDate,
): Map<SlotKind, State> {
  const byKey = loggedIndex(logged);
  let states = new Map<SlotKind, State>();
  const last = addDays(weekStart(today), -7);
  let version: number | null = null;
  // The first Monday on or after the first observation: a week that starts before any plan was
  // seen never counts (lazy observations).
  for (let w = weekStart(addDays(first.at, 6)); w <= last; w = addDays(w, 7)) {
    const p = weekPlan(obs, first, w);
    // A plan version change resets every slot (AC5).
    if (version !== null && p.version !== version) states = new Map();
    version = p.version;
    // A week with a plan change inside it never counts: its meals were logged against two plans.
    if (!p.counted) {
      states = new Map();
      continue;
    }
    for (const slot of p.slots) {
      const c = classifyWeek(byKey.get(`${w}|${slot}`));
      const cls = c === 'high' ? 'up' : c === 'low' ? 'down' : c;
      // A missing or thin week keeps the state and resets both runs (AC5).
      const s = states.get(slot) ?? OFF;
      const nextS =
        cls === 'unknown'
          ? { ...s, up: 0, down: 0 }
          : advance(s, cls, w, 1, 7, B.slotWeeks, B.slotClearWeeks);
      states.set(slot, nextS);
    }
  }
  // A plan change since the last counted week resets every slot (AC5).
  if (version !== current.plan.version) return new Map();
  return states;
}

export interface EvaluateInput {
  readonly timeline: Timeline;
  readonly logged: readonly LoggedWeek[];
  readonly today: IsoDate;
}

/**
 * Replays the timeline day by day (each observation holds until the next, the last through
 * `today`) and the complete logged weeks, with hysteresis. Pure and total.
 */
export function evaluatePlanFit({ timeline, logged, today }: EvaluateInput): PlanFitStatus {
  const obs = usable(timeline, today);
  // `usable` keeps entries up to `today`, so the first is the oldest and the last is in force.
  const first = obs[0];
  const current = obs[obs.length - 1];
  if (!first || !current) return { kinds: [], planVersion: null };
  const kinds: PlanFitSignal[] = [];
  const energy = replayDays(obs, today, energyGap);
  if (energy.raised && energy.since)
    kinds.push({ kind: 'energyBelowEstimate', since: energy.since });
  const protein = replayDays(obs, today, proteinGap);
  if (protein.raised && protein.since)
    kinds.push({ kind: 'proteinBelowEstimate', since: protein.since });
  const slots = replayWeeks(obs, first, current, logged, today);
  for (const slot of SLOT_ORDER) {
    const s = slots.get(slot);
    if (s?.raised && s.since && current.plan.slots.includes(slot))
      kinds.push({ kind: 'slotOftenSkipped', since: s.since, slot });
  }
  return { kinds, planVersion: current.plan.version };
}
