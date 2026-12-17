import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { addDays, daysBetween } from '../dates';
import {
  dateArb,
  householdOpArb,
  personOpArb,
  validHouseholdArb,
  validPersonArb,
} from '../../test/arbitraries/context';
import { CONTEXT_BOUNDS } from './bounds';
import { defaultHouseholdContext, defaultPersonContext } from './defaults';
import { applyHouseholdOps, applyPersonOps, type HouseholdOp, type PersonOp } from './ops';
import { resolveWeek } from './resolve';
import { MAX_ISSUES, validateHouseholdContext, validatePersonContext } from './validate';

const IDS = ['m-a', 'm-b'];
const runs = { numRuns: 200, seed: 2902 };
const ctx = { memberIds: IDS, newId: () => 'new-1' };
const pctx = { newId: () => 'new-1' };
const hArb = validHouseholdArb(IDS);
const opsArb = fc.array(householdOpArb(IDS), { minLength: 1, maxLength: 4 });

function freeze<T>(o: T): T {
  if (o && typeof o === 'object') {
    for (const v of Object.values(o)) freeze(v);
    Object.freeze(o);
  }
  return o;
}
const val = (r: ReturnType<typeof applyHouseholdOps>) => (r.ok ? r.value : null);

/** Keys an op touches; ops with disjoint key sets must commute. */
function keys(o: HouseholdOp): string[] {
  switch (o.op) {
    case 'setEquipment':
      return [`eq:${o.item}`];
    case 'setRhythm':
      return ['rhythm'];
    case 'setCooking':
      return [`cook:${String(o.weekday)}${o.meal}`];
    case 'setPattern':
      return [`pat:${o.memberId}${String(o.weekday)}${o.meal}`];
    case 'setAttendance': {
      const n = daysBetween(o.from, o.to ?? o.from);
      return Array.from({ length: n + 1 }, (_, i) => i).flatMap((i) =>
        o.meals.map((m) => `att:${o.memberId}${addDays(o.from, i)}${m}`),
      );
    }
    case 'setBusy':
      return [`busy:${o.memberId}${o.date}`];
    case 'putMode':
      return [`mode:${o.mode.id ?? 'new-1'}`];
    case 'removeMode':
      return [`mode:${o.id}`];
    case 'putEvent':
      return [`ev:${o.event.id ?? 'new-1'}`];
    case 'removeEvent':
      return [`ev:${o.id}`];
    case 'setBudget':
      return ['shop:budget'];
    case 'setMainStore':
      return ['shop:main'];
    case 'setNovelty':
      return ['novelty'];
  }
}

describe('applyHouseholdOps properties', () => {
  it('O1 valid ops keep the doc valid and canonical; inputs are not mutated', () => {
    fc.assert(
      fc.property(hArb, opsArb, (d, ops) => {
        freeze(d);
        freeze(ops);
        const r = applyHouseholdOps(d, ops, ctx);
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(validateHouseholdContext(r.value, IDS).ok).toBe(true);
        const again = applyHouseholdOps(r.value, [], ctx);
        expect(val(again)).toEqual(r.value);
        const att = r.value.attendance.map(
          (a) => `${a.date}${a.meal === 'lunch' ? '0' : '1'}${a.memberId}`,
        );
        expect(att).toEqual([...att].sort());
      }),
      runs,
    );
  });

  it('O3 idempotence', () => {
    fc.assert(
      fc.property(hArb, householdOpArb(IDS), (d, o) => {
        const once = applyHouseholdOps(d, [o], ctx);
        expect(once.ok).toBe(true);
        if (!once.ok) return;
        // A create-form put is not replayable (its generated id now exists); replay it with that id.
        const again: HouseholdOp =
          o.op === 'putMode' && o.mode.id === undefined
            ? { ...o, mode: { ...o.mode, id: 'new-1' } }
            : o.op === 'putEvent' && o.event.id === undefined
              ? { ...o, event: { ...o.event, id: 'new-1' } }
              : o;
        expect(val(applyHouseholdOps(once.value, [again], ctx))).toEqual(once.value);
      }),
      runs,
    );
  });

  it('O4 ops on different keys commute', () => {
    fc.assert(
      fc.property(hArb, householdOpArb(IDS), householdOpArb(IDS), (d, a, b) => {
        fc.pre(keys(a).every((k) => !keys(b).includes(k)));
        expect(applyHouseholdOps(d, [a, b], ctx)).toEqual(applyHouseholdOps(d, [b, a], ctx));
      }),
      { ...runs, numRuns: 400 },
    );
  });

  it('O5 round-trip with resolveWeek', () => {
    fc.assert(
      fc.property(
        hArb,
        dateArb,
        fc.integer({ min: 0, max: 4 }),
        fc.constantFrom('m-a', 'm-b'),
        fc.constantFrom<('lunch' | 'dinner')[]>(['lunch'], ['dinner'], ['lunch', 'dinner']),
        fc.constantFrom('home', 'out'),
        fc.integer({ min: 0, max: 48 }),
        (d, from, len, m, meals, value, mins) => {
          const to = addDays(from, len);
          const r = applyHouseholdOps(
            d,
            [{ op: 'setAttendance', memberId: m, from, to, meals, value }],
            ctx,
          );
          expect(r.ok).toBe(true);
          if (!r.ok) return;
          const w = resolveWeek({ household: r.value, memberIds: IDS, start: from });
          for (const day of w.days) {
            if (day.date > to) continue;
            for (const meal of meals)
              expect(day.meals[meal].attendance[m]).toMatchObject({ value, source: 'override' });
          }
          const b = applyHouseholdOps(
            d,
            [{ op: 'setBusy', memberId: m, date: from, minutes: mins * 5 }],
            ctx,
          );
          expect(b.ok).toBe(true);
          if (!b.ok) return;
          const day = resolveWeek({ household: b.value, memberIds: IDS, start: from }).days[0];
          for (const meal of ['lunch', 'dinner'] as const)
            if (day?.meals[meal].cook === m)
              expect(day.meals[meal].minutes).toBeLessThanOrEqual(mins * 5);
        },
      ),
      runs,
    );
  });

  it('O2 a faulty op yields ops[i] issues and no document', () => {
    fc.assert(
      fc.property(hArb, opsArb, fc.nat(3), (d, ops, at) => {
        const i = at % ops.length;
        const bad = [...ops];
        bad[i] = { op: 'setBusy', memberId: 'm-a', date: '2028-02-29', minutes: 7 };
        freeze(d);
        freeze(bad);
        const r = applyHouseholdOps(d, bad, ctx);
        expect(r).toEqual({
          ok: false,
          error: 'invalid',
          issues: [{ code: 'badStep', path: `ops[${String(i)}].minutes`, params: { step: 5 } }],
        });
      }),
      runs,
    );
  });

  it('P5 failures never contain label text', () => {
    fc.assert(
      fc.property(hArb, (d) => {
        const r = applyHouseholdOps(
          d,
          [
            {
              op: 'putEvent',
              event: {
                label: '§'.repeat(70),
                anchor: '2028-03-01',
                every: 1,
                meal: 'lunch',
                members: ['zz'],
                effect: 'out',
              },
            },
          ],
          ctx,
        );
        expect(r.ok).toBe(false);
        expect(JSON.stringify(r)).not.toContain('§');
      }),
      runs,
    );
  });

  it('P6 person ops never affect days; household rejects person ops', () => {
    fc.assert(
      fc.property(
        hArb,
        validPersonArb,
        fc.array(personOpArb, { minLength: 1, maxLength: 4 }),
        dateArb,
        (h, p, ops, start) => {
          const r = applyPersonOps(p, ops, pctx);
          const own = r.ok ? r.value : p;
          const a = resolveWeek({
            household: h,
            memberIds: IDS,
            start,
            own: { viewerId: 'm-a', context: own },
          });
          const b = resolveWeek({ household: h, memberIds: IDS, start });
          expect(a.days).toEqual(b.days);
          const rej = applyHouseholdOps(h, ops as unknown as HouseholdOp[], ctx);
          expect(rej.ok).toBe(false);
          expect(
            rej.ok
              ? []
              : (rej.issues ?? []).every(
                  (x) => x.code === 'badShape' && /^ops\[\d+\]\.op$/.test(x.path),
                ),
          ).toBe(true);
        },
      ),
      { ...runs, numRuns: 100 },
    );
  });
});

describe('applyPersonOps properties', () => {
  it('valid ops keep the doc valid, idempotent, no mutation', () => {
    fc.assert(
      fc.property(validPersonArb, personOpArb, (d, o) => {
        freeze(d);
        const once = applyPersonOps(d, [o], pctx);
        if (!once.ok) {
          expect(once.error).toBe('invalid');
          return;
        }
        expect(validatePersonContext(once.value).ok).toBe(true);
        const again: PersonOp =
          o.op === 'putPrivateMode' && o.mode.id === undefined
            ? { ...o, mode: { ...o.mode, id: 'new-1' } }
            : o;
        const twice = applyPersonOps(once.value, [again], pctx);
        expect(twice.ok ? twice.value : null).toEqual(once.value);
      }),
      runs,
    );
  });
  it('rejects household op kinds', () => {
    const r = applyPersonOps(
      defaultPersonContext(),
      [{ op: 'removeMode', id: 'x' }] as unknown as PersonOp[],
      pctx,
    );
    expect(r).toEqual({
      ok: false,
      error: 'invalid',
      issues: [{ code: 'badShape', path: 'ops[0].op' }],
    });
  });
  it('person ops commute on different ids', () => {
    const a: PersonOp = {
      op: 'putPrivateMode',
      mode: { id: 'a', kind: 'sick', from: '2028-03-01', to: '2028-03-02' },
    };
    const b: PersonOp = {
      op: 'putPrivateMode',
      mode: { id: 'b', kind: 'freeMeal', date: '2028-03-01', meal: 'lunch' },
    };
    expect(applyPersonOps(defaultPersonContext(), [a, b], pctx)).toEqual(
      applyPersonOps(defaultPersonContext(), [b, a], pctx),
    );
  });
});

describe('ops examples', () => {
  const d0 = defaultHouseholdContext(IDS);
  const run = (ops: unknown[], d: unknown = d0) => applyHouseholdOps(d, ops as HouseholdOp[], ctx);

  it('create-form ids that collide or are malformed are issues at ops[i].id', () => {
    const ev = {
      label: '§Yoga',
      anchor: '2028-03-01',
      every: 1,
      meal: 'dinner',
      members: ['m-a'],
      effect: 'out',
    };
    const withEv = (id: string) => ({ ...d0, events: [{ ...ev, id }] });
    const put = { op: 'putEvent', event: ev };
    expect(run([put], withEv('new-1'))).toMatchObject({
      ok: false,
      issues: [{ code: 'duplicateId', path: 'ops[0].id' }],
    });
    const bad = applyHouseholdOps(d0, [put] as HouseholdOp[], { ...ctx, newId: () => 'a b' });
    expect(bad).toMatchObject({ ok: false, issues: [{ code: 'badId', path: 'ops[0].id' }] });
    const pm = {
      op: 'putPrivateMode',
      mode: { kind: 'sick', from: '2028-03-01', to: '2028-03-02' },
    };
    const doc = {
      v: 1,
      modes: [{ id: 'new-1', kind: 'sick', from: '2028-03-01', to: '2028-03-02' }],
    };
    expect(applyPersonOps(doc, [pm] as PersonOp[], pctx)).toMatchObject({
      ok: false,
      issues: [{ code: 'duplicateId', path: 'ops[0].id' }],
    });
  });
  it('rejects more than maxOps ops before applying any', () => {
    const op = {
      op: 'setAttendance',
      memberId: 'm-a',
      from: '2028-03-01',
      to: '2028-03-02',
      meals: ['lunch'],
      value: 'out',
    };
    const many = Array.from({ length: CONTEXT_BOUNDS.maxOps + 1 }, () => op);
    const r = run(many);
    expect(r.ok).toBe(false);
    if (!r.ok)
      expect(r.issues).toEqual([
        { code: 'tooMany', path: 'ops', params: { max: CONTEXT_BOUNDS.maxOps } },
      ]);
    expect(run(many.slice(1)).ok).toBe(true);
    const p = applyPersonOps(defaultPersonContext(), many as unknown as PersonOp[], pctx);
    expect(p.ok).toBe(false);
  });

  it('setAttendance over a range then null on the middle day', () => {
    const set = run([
      {
        op: 'setAttendance',
        memberId: 'm-a',
        from: '2028-03-01',
        to: '2028-03-03',
        meals: ['lunch'],
        value: 'out',
      },
    ]);
    expect(set.ok && set.value.attendance.map((a) => a.date)).toEqual([
      '2028-03-01',
      '2028-03-02',
      '2028-03-03',
    ]);
    const cleared = run(
      [{ op: 'setAttendance', memberId: 'm-a', from: '2028-03-02', meals: ['lunch'], value: null }],
      val(set),
    );
    expect(cleared.ok && cleared.value.attendance.map((a) => a.date)).toEqual([
      '2028-03-01',
      '2028-03-03',
    ]);
  });
  it('putEvent without id uses newId and trims label; remove of missing id is a no-op', () => {
    const r = run([
      {
        op: 'putEvent',
        event: {
          label: '  §Yoga ',
          anchor: '2028-03-01',
          every: 1,
          meal: 'dinner',
          members: ['m-a'],
          effect: 'out',
        },
      },
      { op: 'removeMode', id: 'nope' },
      { op: 'removeEvent', id: 'nope' },
    ]);
    expect(r.ok && r.value.events).toMatchObject([{ id: 'new-1', label: '§Yoga' }]);
  });
  it('setEquipment freezer false with useFreezer true is needsFreezer', () => {
    const d = { ...d0, equipment: ['freezer'], rhythm: { ...d0.rhythm, useFreezer: true } };
    expect(run([{ op: 'setEquipment', item: 'freezer', enabled: false }], d)).toEqual({
      ok: false,
      error: 'invalid',
      issues: [{ code: 'needsFreezer', path: 'rhythm.useFreezer' }],
    });
  });
  it('63-day mode and lunchbox at dinner are rejected', () => {
    const r = run([
      { op: 'putMode', mode: { kind: 'away', from: '2028-03-01', to: '2028-05-02' } },
      {
        op: 'setAttendance',
        memberId: 'm-a',
        from: '2028-03-01',
        meals: ['lunch', 'dinner'],
        value: 'lunchbox',
      },
    ]);
    expect(r.ok ? [] : r.issues?.map((i) => [i.code, i.path])).toEqual([
      ['rangeTooLong', 'ops[0].mode.to'],
      ['lunchboxNotLunch', 'ops[1].value'],
    ]);
  });
  it('covers every op kind, caps on result and malformed input', () => {
    const r = run([
      {
        op: 'setRhythm',
        rhythm: { kind: 'batch', batchDays: [3, 1], fridgeDays: 2, useFreezer: false },
      },
      { op: 'setCooking', weekday: 2, meal: 'dinner', capacity: { cook: 'm-b', minutes: 45 } },
      { op: 'setPattern', memberId: 'm-b', weekday: 0, meal: 'lunch', value: 'lunchbox' },
      { op: 'setEquipment', item: 'oven', enabled: true },
      { op: 'setEquipment', item: 'blender', enabled: true },
      { op: 'putMode', mode: { id: 'h', kind: 'holiday', from: '2028-03-01', to: '2028-03-02' } },
    ]);
    expect(r.ok && r.value.rhythm.batchDays).toEqual([1, 3]);
    expect(r.ok && r.value.equipment).toEqual(['oven', 'blender']);
    expect(r.ok && r.value.cooking[2].dinner).toEqual({ cook: 'm-b', minutes: 45 });
    const many = Array.from({ length: 21 }, (_, i) => ({
      op: 'putMode',
      mode: { id: `m${String(i)}`, kind: 'away', from: '2028-03-01', to: '2028-03-01' },
    }));
    expect(run(many)).toMatchObject({ ok: false, issues: [{ code: 'tooMany', path: 'modes' }] });
    expect(run('x' as unknown as unknown[])).toMatchObject({ ok: false });
    expect(
      run([
        null,
        { op: 'nope' },
        { op: 'setBusy', memberId: 'zz', date: '2028-01-01', minutes: null },
      ]),
    ).toMatchObject({ ok: false });
    expect(run([], { v: 2 })).toMatchObject({ ok: false });
    expect(applyPersonOps({ v: 2 }, [], pctx).ok).toBe(false);
    expect(applyPersonOps(defaultPersonContext(), 'x' as unknown as PersonOp[], pctx).ok).toBe(
      false,
    );
    expect(applyPersonOps(defaultPersonContext(), [null as unknown as PersonOp], pctx).ok).toBe(
      false,
    );
    const rb = run([
      { op: 'setBusy', memberId: 'm-a', date: '2028-01-01', minutes: 10 },
      { op: 'setBusy', memberId: 'm-a', date: '2028-01-01', minutes: null },
    ]);
    expect(rb.ok && rb.value.busy).toEqual([]);
  });
});

describe('issue count is bounded (029b AC9)', () => {
  const big = 30_000;
  const issuesOf = (r: { ok: boolean; issues?: readonly unknown[] }) => r.issues ?? [];

  it('never reports more than MAX_ISSUES for arbitrary ops', () => {
    fc.assert(
      fc.property(fc.array(fc.anything(), { maxLength: CONTEXT_BOUNDS.maxOps }), (ops) => {
        const h = applyHouseholdOps(defaultHouseholdContext(IDS), ops as HouseholdOp[], ctx);
        const p = applyPersonOps(defaultPersonContext(), ops as PersonOp[], pctx);
        expect(issuesOf(h).length).toBeLessThanOrEqual(MAX_ISSUES);
        expect(issuesOf(p).length).toBeLessThanOrEqual(MAX_ISSUES);
      }),
      runs,
    );
  });

  it('a huge meals array, members array or unknown-key object is one issue, not one per item', () => {
    const meals = applyHouseholdOps(
      defaultHouseholdContext(IDS),
      [
        {
          op: 'setAttendance',
          memberId: 'm-a',
          from: '2028-03-01',
          meals: Array(big).fill(0),
          value: 'out',
        } as unknown as HouseholdOp,
      ],
      ctx,
    );
    expect(issuesOf(meals)).toEqual([
      { code: 'tooMany', path: 'ops[0].meals', params: { max: 2 } },
    ]);
    const members = applyHouseholdOps(
      defaultHouseholdContext(IDS),
      [
        {
          op: 'putEvent',
          event: {
            label: 'x',
            anchor: '2028-03-01',
            every: 1,
            meal: 'lunch',
            members: Array(big).fill(0),
            effect: 'out',
          },
        } as unknown as HouseholdOp,
      ],
      ctx,
    );
    expect(issuesOf(members)).toContainEqual({
      code: 'tooMany',
      path: 'ops[0].event.members',
      params: { max: IDS.length },
    });
    expect(issuesOf(members).length).toBeLessThan(5);
    const extra = Object.fromEntries(Array.from({ length: 9000 }, (_, i) => [`k${String(i)}`, 1]));
    const keysH = applyHouseholdOps(
      defaultHouseholdContext(IDS),
      [{ op: 'removeMode', id: 'x', ...extra } as unknown as HouseholdOp],
      ctx,
    );
    const keysP = applyPersonOps(
      defaultPersonContext(),
      [{ op: 'removePrivateMode', id: 'x', ...extra } as unknown as PersonOp],
      pctx,
    );
    expect(issuesOf(keysH)).toEqual([{ code: 'badShape', path: 'ops[0]' }]);
    expect(issuesOf(keysP)).toEqual([{ code: 'badShape', path: 'ops[0]' }]);
  });

  it('many per-op issues are truncated to MAX_ISSUES with a root tooMany last', () => {
    const op = { op: 'setBusy', memberId: 'nobody', date: 'x', minutes: 'x' };
    const r = applyHouseholdOps(
      defaultHouseholdContext(IDS),
      Array(CONTEXT_BOUNDS.maxOps).fill(op) as HouseholdOp[],
      ctx,
    );
    const issues = issuesOf(r);
    expect(issues).toHaveLength(MAX_ISSUES);
    expect(issues.at(-1)).toEqual({ code: 'tooMany', path: '', params: { max: MAX_ISSUES } });
  });
});
