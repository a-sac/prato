import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { addDays, daysBetween, weekStart, type IsoDate } from '../dates';
import type { SlotKind } from '../plan-rules/types';
import {
  deepFreeze,
  loggedArb,
  must,
  obs,
  restObs,
  RUNS,
  START,
  timelineArb,
} from '../../test/arbitraries/plan-fit';
import {
  classifyGap,
  classifyWeek,
  energyGap,
  evaluatePlanFit,
  PLAN_FIT_BOUNDS as B,
  proteinGap,
  type LoggedWeek,
  type Observation,
  type PlanFitSignal,
  type PlanFitStatus,
} from './index';

const at = (n: number): IsoDate => addDays(START, n);

function activeOn(tl: readonly Observation[], d: IsoDate): Observation | null {
  let f: Observation | null = null;
  for (const o of tl) if (o.at <= d) f = o;
  return f;
}

/** Brute-force day-array reference of AC4 and AC5. */
function reference(
  tl: readonly Observation[],
  logged: readonly LoggedWeek[],
  today: IsoDate,
): PlanFitStatus {
  const cur = activeOn(tl, today);
  if (!cur) return { kinds: [], planVersion: null };
  const first = must(tl[0]);
  const kinds: PlanFitSignal[] = [];
  for (const [kind, gapOf] of [
    ['energyBelowEstimate', energyGap],
    ['proteinBelowEstimate', proteinGap],
  ] as const) {
    let raised = false;
    let since: IsoDate | null = null;
    let above = 0;
    let clear = 0;
    let ver: number | null = null;
    for (let d = first.at; d <= today; d = addDays(d, 1)) {
      const o = must(activeOn(tl, d));
      if (ver !== null && o.plan.version !== ver) {
        raised = false;
        since = null;
        above = 0;
        clear = 0;
      }
      ver = o.plan.version;
      const c = classifyGap(gapOf(o));
      if (c === 'unknown') {
        raised = false;
        since = null;
        above = 0;
        clear = 0;
      } else if (c === 'band') {
        above = 0;
        clear = 0;
      } else if (c === 'above') {
        above++;
        clear = 0;
        if (!raised && above >= 21) {
          raised = true;
          since = d;
        }
      } else {
        clear++;
        above = 0;
        if (raised && clear >= 14) {
          raised = false;
          since = null;
        }
      }
    }
    if (raised && since) kinds.push({ kind, since });
  }
  const entries = new Map<string, LoggedWeek>();
  for (const w of logged) {
    const k = `${w.weekStart}|${w.slot}`;
    if (!entries.has(k)) entries.set(k, w);
  }
  const st = new Map<
    SlotKind,
    { raised: boolean; since: IsoDate | null; hi: number; lo: number }
  >();
  let ver: number | null = null;
  for (let w = weekStart(first.at); w <= addDays(weekStart(today), -7); w = addDays(w, 7)) {
    // Day by day: the week counts only when all 7 days are under one observed version.
    const days = [0, 1, 2, 3, 4, 5, 6].map((i) => activeOn(tl, addDays(w, i)));
    const end = days[6] ?? null;
    if (end && ver !== null && ver !== end.plan.version) st.clear();
    if (end) ver = end.plan.version;
    const full = days.every((d) => d !== null && d.plan.version === end?.plan.version);
    if (!full) continue;
    const slots = must(end).plan.slots.filter((k) => days.every((d) => d?.plan.slots.includes(k)));
    for (const slot of slots) {
      const s = st.get(slot) ?? { raised: false, since: null, hi: 0, lo: 0 };
      const c = classifyWeek(entries.get(`${w}|${slot}`));
      if (c === 'unknown' || c === 'band') {
        s.hi = 0;
        s.lo = 0;
      } else if (c === 'high') {
        s.hi++;
        s.lo = 0;
        if (!s.raised && s.hi >= 3) {
          s.raised = true;
          s.since = w;
        }
      } else {
        s.lo++;
        s.hi = 0;
        if (s.raised && s.lo >= 2) {
          s.raised = false;
          s.since = null;
        }
      }
      st.set(slot, s);
    }
  }
  if (ver === cur.plan.version)
    for (const [slot, s] of [...st].sort(
      (a, b) =>
        [
          'breakfast',
          'midMorning',
          'lunch',
          'afternoonSnack',
          'dinner',
          'supper',
          'preWorkout',
          'postWorkout',
        ].indexOf(a[0]) -
        [
          'breakfast',
          'midMorning',
          'lunch',
          'afternoonSnack',
          'dinner',
          'supper',
          'preWorkout',
          'postWorkout',
        ].indexOf(b[0]),
    ))
      if (s.raised && s.since && cur.plan.slots.includes(slot))
        kinds.push({ kind: 'slotOftenSkipped', since: s.since, slot });
  return { kinds, planVersion: cur.plan.version };
}

const todayArb = fc.integer({ min: 0, max: 200 }).map(at);
const cfg = { numRuns: RUNS, seed: 2025 };

describe('evaluatePlanFit properties', () => {
  it('F1 model-based: equals the brute-force day-array reference', () => {
    fc.assert(
      fc.property(timelineArb, loggedArb(30), todayArb, (tl, logged, today) => {
        expect(evaluatePlanFit({ timeline: tl, logged, today })).toEqual(
          reference(tl, logged, today),
        );
      }),
      cfg,
    );
  });

  it('F2 persistence: a raised kind has ≥ 21 contiguous above days under one version ending on since', () => {
    fc.assert(
      fc.property(timelineArb, todayArb, (tl, today) => {
        const st = evaluatePlanFit({ timeline: tl, logged: [], today });
        for (const k of st.kinds) {
          const gapOf = k.kind === 'energyBelowEstimate' ? energyGap : proteinGap;
          const v = must(activeOn(tl, k.since)).plan.version;
          for (let i = 0; i < B.enterDays; i++) {
            const o = must(activeOn(tl, addDays(k.since, -i)));
            expect(o.plan.version).toBe(v);
            expect(classifyGap(gapOf(o))).toBe('above');
          }
        }
      }),
      cfg,
    );
  });

  it('F3 no flapping: successive raises without a reset are ≥ 35 days apart', () => {
    fc.assert(
      fc.property(timelineArb, (tl) => {
        const last = addDays(must(tl[tl.length - 1]).at, 60);
        for (const kind of ['energyBelowEstimate', 'proteinBelowEstimate'] as const) {
          const gapOf = kind === 'energyBelowEstimate' ? energyGap : proteinGap;
          let prevRaised = false;
          let lastRaise: IsoDate | null = null;
          let ver: number | null = null;
          for (let d = must(tl[0]).at; d <= last; d = addDays(d, 1)) {
            const o = must(activeOn(tl, d));
            if ((ver !== null && ver !== o.plan.version) || classifyGap(gapOf(o)) === 'unknown')
              lastRaise = null;
            ver = o.plan.version;
            const raised = evaluatePlanFit({ timeline: tl, logged: [], today: d }).kinds.some(
              (k) => k.kind === kind,
            );
            if (raised && !prevRaised) {
              if (lastRaise) expect(daysBetween(lastRaise, d)).toBeGreaterThanOrEqual(35);
              lastRaise = d;
            }
            prevRaised = raised;
          }
        }
      }),
      { numRuns: 60, seed: 3 },
    );
  });

  it('F3 a gap strictly inside the band never changes state', () => {
    const bandPlan = fc.constantFrom(1820, 1850, 1880); // gaps 9 %, 7.5 %, 6 % of 2000
    fc.assert(
      fc.property(
        fc.array(fc.tuple(fc.integer({ min: 1, max: 20 }), bandPlan), { maxLength: 10 }),
        fc.integer({ min: 0, max: 120 }),
        (xs, extra) => {
          const raisedTl: Observation[] = [restObs(START, 1500, 2000)];
          let d = at(B.enterDays - 1);
          for (const [g, p] of xs) {
            d = addDays(d, g);
            raisedTl.push(restObs(d, p, 2000));
          }
          const today = addDays(d, extra);
          expect(evaluatePlanFit({ timeline: raisedTl, logged: [], today }).kinds).toHaveLength(1);
          const offTl = [restObs(START, 2000, 2000), ...raisedTl.slice(1)];
          expect(evaluatePlanFit({ timeline: offTl, logged: [], today }).kinds).toHaveLength(0);
        },
      ),
      cfg,
    );
  });

  it('F4 one direction: a plan at or above each lower bound never raises energy or protein', () => {
    const above = fc.record({
      gap: fc.integer({ min: 1, max: 40 }),
      version: fc.integer({ min: 1, max: 2 }),
      days: fc.integer({ min: 0, max: 7 }),
      lo: fc.integer({ min: 120, max: 400 }).map((n) => n * 10),
      over: fc.integer({ min: 0, max: 300 }).map((n) => n * 10),
      plo: fc.integer({ min: 40, max: 250 }),
      pover: fc.integer({ min: 0, max: 100 }),
    });
    fc.assert(
      fc.property(
        fc.array(above, { minLength: 1, maxLength: 20 }),
        fc.integer({ min: 0, max: 400 }),
        (xs, t) => {
          let d = START;
          const tl = xs.map((x, i) => {
            if (i > 0) d = addDays(d, x.gap);
            return obs({
              at: d,
              version: x.version,
              days: x.days,
              plan: {
                training: [x.lo + x.over, x.plo + x.pover],
                rest: [x.lo + x.over, x.plo + x.pover],
              },
              est: {
                training: [
                  [x.lo, x.lo + 500],
                  [x.plo, x.plo + 40],
                ],
                rest: [
                  [x.lo, x.lo + 500],
                  [x.plo, x.plo + 40],
                ],
              },
            });
          });
          expect(evaluatePlanFit({ timeline: tl, logged: [], today: at(t) }).kinds).toEqual([]);
        },
      ),
      cfg,
    );
  });

  it('F5 reset: a version change turns every kind off on that day', () => {
    fc.assert(
      fc.property(timelineArb, loggedArb(30), (tl, logged) => {
        tl.forEach((o, i) => {
          const prev = tl[i - 1];
          if (prev && prev.plan.version !== o.plan.version)
            expect(evaluatePlanFit({ timeline: tl, logged, today: o.at }).kinds).toEqual([]);
        });
      }),
      cfg,
    );
  });

  it('F9 purity: deep-frozen inputs never throw and repeated calls are deep-equal', () => {
    fc.assert(
      fc.property(timelineArb, loggedArb(30), todayArb, (tl, logged, today) => {
        const input = deepFreeze({ timeline: tl, logged, today });
        const a = evaluatePlanFit(input);
        expect(evaluatePlanFit(input)).toEqual(a);
      }),
      cfg,
    );
  });
});

describe('evaluatePlanFit examples', () => {
  const base = [obs({ at: START })]; // gap ≈ 20.9 %

  it('raises on the 21st above day, not the 20th', () => {
    expect(evaluatePlanFit({ timeline: base, logged: [], today: at(19) }).kinds).toEqual([]);
    expect(evaluatePlanFit({ timeline: base, logged: [], today: at(20) })).toEqual({
      kinds: [{ kind: 'energyBelowEstimate', since: at(20) }],
      planVersion: 1,
    });
  });

  it('a gap of exactly 0.10 raises; 0.0999 does not', () => {
    expect(
      evaluatePlanFit({ timeline: [restObs(START, 2250, 2500)], logged: [], today: at(30) }).kinds,
    ).toHaveLength(1);
    expect(classifyGap(0.0999)).toBe('band');
    expect(
      evaluatePlanFit({ timeline: [restObs(START, 2250.25, 2500)], logged: [], today: at(30) })
        .kinds,
    ).toEqual([]);
  });

  it('classifies thresholds', () => {
    expect(classifyGap(null)).toBe('unknown');
    expect(classifyGap(Number.NaN)).toBe('unknown');
    expect(classifyGap(0.05)).toBe('band');
    expect(classifyGap(0.0499)).toBe('clear');
    expect(classifyGap(-1)).toBe('clear');
  });

  it('13 clear days stay raised; the 14th clears', () => {
    const tl = [restObs(START, 2000, 2500), restObs(at(21), 2500, 2500)];
    expect(evaluatePlanFit({ timeline: tl, logged: [], today: at(33) }).kinds).toHaveLength(1);
    expect(evaluatePlanFit({ timeline: tl, logged: [], today: at(34) }).kinds).toEqual([]);
  });

  it('band days keep a raised state', () => {
    const tl = [restObs(START, 2000, 2500), restObs(at(21), 2310, 2500)];
    expect(evaluatePlanFit({ timeline: tl, logged: [], today: at(120) }).kinds).toHaveLength(1);
  });

  it('an estimated plan target gives unknown, never a claim', () => {
    const tl = [obs({ at: START, plan: { training: [null, null], rest: [null, null] } })];
    expect(evaluatePlanFit({ timeline: tl, logged: [], today: at(60) }).kinds).toEqual([]);
    const raisedThenUnknown = [obs({ at: START }), obs({ at: at(30), est: null })];
    expect(
      evaluatePlanFit({ timeline: raisedThenUnknown, logged: [], today: at(30) }).kinds,
    ).toEqual([]);
  });

  it('a new plan version gets its own 21 days', () => {
    const tl = [obs({ at: START }), obs({ at: at(25), version: 2 })];
    expect(evaluatePlanFit({ timeline: tl, logged: [], today: at(44) }).kinds).toEqual([]);
    expect(evaluatePlanFit({ timeline: tl, logged: [], today: at(45) }).kinds).toEqual([
      { kind: 'energyBelowEstimate', since: at(45) },
    ]);
  });

  it('is empty before the first observation and ignores future entries', () => {
    expect(evaluatePlanFit({ timeline: base, logged: [], today: at(-1) })).toEqual({
      kinds: [],
      planVersion: null,
    });
    expect(evaluatePlanFit({ timeline: [], logged: [], today: START })).toEqual({
      kinds: [],
      planVersion: null,
    });
    const tl = [obs({ at: START }), obs({ at: START }), obs({ at: at(200), version: 9 })];
    expect(evaluatePlanFit({ timeline: tl, logged: [], today: at(20) }).planVersion).toBe(1);
  });

  describe('slotOftenSkipped (AC5)', () => {
    const tl = [obs({ at: START, plan: { training: [3000, 200], rest: [3000, 200] } })];
    const week = (
      n: number,
      logged: number,
      skipped: number,
      slot: SlotKind = 'lunch',
    ): LoggedWeek => ({
      weekStart: at(7 * n),
      slot,
      logged,
      skipped,
    });

    it('raises after 3 counted weeks ≥ 60 % and clears after 2 weeks below 40 %', () => {
      const logged = [week(0, 5, 3), week(1, 5, 4), week(2, 6, 6), week(3, 5, 1), week(4, 5, 1)];
      expect(evaluatePlanFit({ timeline: tl, logged, today: at(20) }).kinds).toEqual([]);
      expect(evaluatePlanFit({ timeline: tl, logged, today: at(21) }).kinds).toEqual([
        { kind: 'slotOftenSkipped', since: at(14), slot: 'lunch' },
      ]);
      expect(evaluatePlanFit({ timeline: tl, logged, today: at(28) }).kinds).toHaveLength(1);
      expect(evaluatePlanFit({ timeline: tl, logged, today: at(35) }).kinds).toEqual([]);
    });

    it('a week with 3 logged slots is unknown: runs reset, state stays', () => {
      const thin = [week(0, 5, 3), week(1, 3, 3), week(2, 6, 6), week(3, 6, 6)];
      expect(classifyWeek(thin[1])).toBe('unknown');
      expect(evaluatePlanFit({ timeline: tl, logged: thin, today: at(28) }).kinds).toEqual([]);
      const raisedThenGap = [week(0, 5, 3), week(1, 5, 4), week(2, 6, 6), week(4, 5, 0)];
      expect(
        evaluatePlanFit({ timeline: tl, logged: raisedThenGap, today: at(35) }).kinds,
      ).toHaveLength(1);
    });

    it('ignores malformed and duplicate entries, and slots outside the plan', () => {
      const logged = [
        week(0, 5, 6),
        week(0, 4.5, 3),
        week(0, 5, 3),
        week(0, 5, 0),
        week(1, 5, 4),
        week(2, 6, 6),
        week(0, 5, 5, 'supper'),
        week(1, 5, 5, 'supper'),
        week(2, 5, 5, 'supper'),
      ];
      expect(evaluatePlanFit({ timeline: tl, logged, today: at(21) }).kinds).toEqual([
        { kind: 'slotOftenSkipped', since: at(14), slot: 'lunch' },
      ]);
    });

    it('a plan version change resets it', () => {
      const v2 = [
        ...tl,
        obs({ at: at(22), version: 2, plan: { training: [3000, 200], rest: [3000, 200] } }),
      ];
      const logged = [week(0, 5, 3), week(1, 5, 4), week(2, 6, 6)];
      expect(evaluatePlanFit({ timeline: v2, logged, today: at(22) }).kinds).toEqual([]);
      expect(evaluatePlanFit({ timeline: v2, logged, today: at(49) }).kinds).toEqual([]);
    });

    it('counts only weeks fully under one observed plan version (mid-week change)', () => {
      const plan: { training: [number, number]; rest: [number, number] } = {
        training: [3000, 200],
        rest: [3000, 200],
      };
      // v2 is first seen on a Thursday: week 2 is partly under v1 and never counts.
      const v2 = [...tl, obs({ at: at(17), version: 2, plan })];
      const logged = [0, 1, 2, 3, 4, 5].map((n) => week(n, 5, 5));
      expect(evaluatePlanFit({ timeline: v2, logged, today: at(35) }).kinds).toEqual([]);
      expect(evaluatePlanFit({ timeline: v2, logged, today: at(42) }).kinds).toEqual([
        { kind: 'slotOftenSkipped', since: at(35), slot: 'lunch' },
      ]);
    });

    it('a week before the first observation never counts (lazy observations)', () => {
      const late = [obs({ at: at(3), plan: { training: [3000, 200], rest: [3000, 200] } })];
      const logged = [0, 1, 2, 3].map((n) => week(n, 5, 5));
      expect(evaluatePlanFit({ timeline: late, logged, today: at(21) }).kinds).toEqual([]);
      expect(evaluatePlanFit({ timeline: late, logged, today: at(28) }).kinds).toEqual([
        { kind: 'slotOftenSkipped', since: at(21), slot: 'lunch' },
      ]);
    });
  });
});
