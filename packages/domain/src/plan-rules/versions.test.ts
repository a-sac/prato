import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  PERSON_A as A,
  PERSON_B as B,
  SYNTHETIC_PLAN,
  deepFreeze,
  validPlanArb,
  versionOpArb,
  type VersionOp,
} from '../../test/arbitraries/plan-rules';
import { copy } from '../../test/paths';
import type { PlanRulesContent, PlanRulesVersion } from './types';
import { validatePlanRules } from './validate';
import * as versions from './versions';
import {
  VERSION_ERRORS,
  activateDraft,
  activeVersion,
  saveDraft,
  type VersionError,
  type VersionHistory,
  type VersionResult,
} from './versions';

const T0 = '2026-01-01T10:00:00.000Z';
const T1 = '2026-01-02T10:00:00.000Z';
const T2 = '2026-01-03T10:00:00.000Z';
const BAD: PlanRulesContent = { ...SYNTHETIC_PLAN, tolerance: { pct: 0.5 } };
const OTHER: PlanRulesContent = { ...SYNTHETIC_PLAN, notes: 'Outra nota' };
const runs = { numRuns: 200, seed: 2020 };

function ok(r: VersionResult) {
  if (!r.ok) throw new Error(`expected ok, got ${r.error}`);
  return r.value;
}

const save = (h: VersionHistory, p: string, id: string, content = SYNTHETIC_PLAN, at = T0) =>
  saveDraft(h, p, { id, content, source: 'manual', at });
const activate = (h: VersionHistory, p: string, draftId: string, from = '2026-01-05', at = T1) =>
  activateDraft(h, p, { draftId, effectiveFrom: from, at });

/** P's history with v1 active from `from` and v2 an open draft based on it. */
function activeAndDraft(p = A, from = '2026-01-05'): VersionHistory {
  let h = ok(save([], p, `${p}-1`)).history;
  h = ok(activate(h, p, `${p}-1`, from)).history;
  return ok(save(h, p, `${p}-2`, OTHER, T2)).history;
}

const version = (over: Partial<PlanRulesVersion>): PlanRulesVersion => ({
  id: 'x',
  personId: A,
  version: 1,
  status: 'draft',
  basedOn: null,
  source: 'manual',
  effectiveFrom: null,
  createdAt: T0,
  updatedAt: T0,
  activatedAt: null,
  content: SYNTHETIC_PLAN,
  ...over,
});
const active = (over: Partial<PlanRulesVersion>) =>
  version({ status: 'active', effectiveFrom: '2026-01-05', activatedAt: T1, ...over });

describe('saveDraft (AC1, AC2)', () => {
  it('creates version 1 with basedOn null', () => {
    const { history, changed } = ok(save([], A, 'v1'));
    expect(history).toEqual([version({ id: 'v1' })]);
    expect(changed).toEqual(history);
    expect(changed[0]).toBe(history[0]);
  });

  it('re-saving replaces only the open draft, keeping id, number, basedOn and createdAt', () => {
    const h = activeAndDraft();
    const { history, changed } = ok(
      saveDraft(h, A, { id: 'ignored', content: OTHER, source: 'pdf', at: T2 }),
    );
    const prev = h[1];
    expect(changed).toEqual([{ ...prev, content: OTHER, source: 'pdf', updatedAt: T2 }]);
    expect(changed[0]?.content).toBe(OTHER);
    expect(history).toHaveLength(2);
    expect(history[0]).toBe(h[0]);
    expect(history[1]).toBe(changed[0]);
  });

  it('a draft after activation is based on the active version and appended', () => {
    let h = ok(save([], A, 'v1')).history;
    h = ok(activate(h, A, 'v1')).history;
    const r = ok(save(h, A, 'v2', OTHER, T2));
    expect(r.changed).toEqual([
      version({ id: 'v2', version: 2, basedOn: 1, content: OTHER, createdAt: T2, updatedAt: T2 }),
    ]);
    expect(r.history[0]).toBe(h[0]);
    expect(r.history[1]).toBe(r.changed[0]);
  });

  it('numbers versions after the highest own version', () => {
    const h = [
      version({ id: 'a', version: 4, status: 'superseded' }),
      version({ id: 'b', personId: B, version: 9 }),
    ];
    expect(ok(save(h, A, 'c')).changed[0]?.version).toBe(5);
  });

  it('rejects invalid content with the validator errors; warnings never block', () => {
    expect(save([], A, 'v1', BAD)).toEqual({
      ok: false,
      error: 'invalid',
      issues: [{ code: 'outOfBounds', path: 'tolerance.pct', params: { min: 0, max: 0.25 } }],
    });
    const low: PlanRulesContent = {
      ...SYNTHETIC_PLAN,
      daily: {
        rest: { kcal: { min: 900, max: 1000, source: 'dietitian', reviewStatus: 'pending' } },
      },
    };
    expect(validatePlanRules(low).warnings).not.toEqual([]);
    expect(save([], A, 'v1', low).ok).toBe(true);
  });

  it('a malformed content value is invalid, never a throw', () => {
    for (const bad of [null, 'plan', 7, [], { groups: 1 }]) {
      const r = save([], A, 'v1', bad as unknown as PlanRulesContent);
      expect(r).toEqual(expect.objectContaining({ ok: false, error: 'invalid' }));
    }
  });

  it('rejects a bidi override in notes as invalid (badText)', () => {
    const r = save([], A, 'v1', { ...SYNTHETIC_PLAN, notes: 'a‮b' });
    expect(r).toEqual({
      ok: false,
      error: 'invalid',
      issues: [{ code: 'badText', path: 'notes' }],
    });
  });

  it('duplicateId when creating with an own id; an open draft ignores the id', () => {
    let h = ok(save([], A, 'v1')).history;
    h = ok(activate(h, A, 'v1')).history;
    expect(save(h, A, 'v1')).toEqual({ ok: false, error: 'duplicateId' });
    h = ok(save(h, A, 'v2')).history;
    expect(ok(save(h, A, 'v1', OTHER)).changed[0]?.id).toBe('v2');
  });

  it("an id naming another person's version is personMismatch", () => {
    const h = activeAndDraft(B);
    expect(save(h, A, `${B}-1`)).toEqual({ ok: false, error: 'personMismatch' });
    const mine = ok(save(h, A, 'a1')).history;
    expect(save(mine, A, `${B}-2`, OTHER)).toEqual({ ok: false, error: 'personMismatch' });
  });
});

describe('activateDraft (AC3, AC4)', () => {
  it('activates the draft and supersedes the previous active, content unchanged', () => {
    const h = activeAndDraft(A, '2026-01-05');
    const [v1, v2] = h;
    const { history, changed } = ok(activate(h, A, `${A}-2`, '2026-02-01', '2026-01-30T08:00Z'));
    expect(changed).toEqual([
      { ...v1, status: 'superseded', updatedAt: '2026-01-30T08:00Z' },
      {
        ...v2,
        status: 'active',
        effectiveFrom: '2026-02-01',
        activatedAt: '2026-01-30T08:00Z',
        updatedAt: '2026-01-30T08:00Z',
      },
    ]);
    expect(changed[0]?.content).toBe(v1?.content);
    expect(changed[1]?.content).toBe(v2?.content);
    expect(history).toEqual(changed);
    expect(activeVersion(history, A)?.id).toBe(`${A}-2`);
  });

  it('a first activation changes only the draft, for any real date', () => {
    const h = ok(save([], A, 'v1')).history;
    const r = ok(activate(h, A, 'v1', '1999-12-31'));
    expect(r.changed.map((v) => [v.id, v.status])).toEqual([['v1', 'active']]);
  });

  it('may backdate to exactly the active date, not one day earlier', () => {
    const h = activeAndDraft(A, '2026-01-10');
    expect(activate(h, A, `${A}-2`, '2026-01-09')).toEqual({
      ok: false,
      error: 'effectiveFromBeforeActive',
    });
    expect(ok(activate(h, A, `${A}-2`, '2026-01-10')).changed).toHaveLength(2);
  });

  it('fails with notFound, notDraft, badDate and invalid, first match wins', () => {
    const h = activeAndDraft();
    expect(activate(h, A, 'nope')).toEqual({ ok: false, error: 'notFound' });
    expect(activate(h, A, `${A}-1`, '2026-02-30')).toEqual({ ok: false, error: 'notDraft' });
    expect(activate(h, A, `${A}-2`, '2026-02-30')).toEqual({ ok: false, error: 'badDate' });
    expect(activate(h, A, `${A}-2`, '2026-1-04')).toEqual({ ok: false, error: 'badDate' });
    const tampered = h.map((v) => (v.status === 'draft' ? { ...v, content: BAD } : v));
    expect(activate(tampered, A, `${A}-2`, '2000-01-01')).toEqual({
      ok: false,
      error: 'invalid',
      issues: [{ code: 'outOfBounds', path: 'tolerance.pct', params: { min: 0, max: 0.25 } }],
    });
  });

  it('a stored draft from before the plain-text rule (NUL in a name) is invalid', () => {
    const [g, ...rest] = SYNTHETIC_PLAN.groups;
    if (!g) throw new Error('no group');
    const legacy = version({
      id: 'old',
      content: { ...SYNTHETIC_PLAN, groups: [{ ...g, name: 'Cere\u0000ais' }, ...rest] },
    });
    expect(activate([legacy], A, 'old')).toEqual({
      ok: false,
      error: 'invalid',
      issues: [{ code: 'badText', path: 'groups[0].name' }],
    });
  });

  it("another person's draft is personMismatch, with nothing changed", () => {
    const h = deepFreeze(activeAndDraft(B));
    expect(activate(h, A, `${B}-2`)).toEqual({ ok: false, error: 'personMismatch' });
    expect(activeVersion(h, B)?.id).toBe(`${B}-1`);
  });
});

describe('only path to active (AC5)', () => {
  it('versions.ts exports exactly the lifecycle API', () => {
    expect(Object.keys(versions).sort()).toEqual([
      'VERSION_ERRORS',
      'activateDraft',
      'activeVersion',
      'saveDraft',
    ]);
    expect(VERSION_ERRORS).toEqual([
      'invalid',
      'notFound',
      'notDraft',
      'badDate',
      'effectiveFromBeforeActive',
      'personMismatch',
      'corruptHistory',
      'duplicateId',
    ]);
  });

  it('saveDraft never yields a new active version', () => {
    fc.assert(
      fc.property(validPlanArb, (c) => {
        const h = activeAndDraft();
        for (const r of [save([], A, 'n', c), save(h, A, 'n', c), save(h, B, 'n', c)]) {
          const v = ok(r);
          for (const x of v.history) if (x.status === 'active') expect(h.includes(x)).toBe(true);
          expect(v.changed.every((x) => x.status === 'draft')).toBe(true);
        }
      }),
      { numRuns: 50, seed: 2020 },
    );
  });
});

describe('malformed history fails closed (AC7)', () => {
  const malformed: [string, VersionHistory][] = [
    ['two actives', [active({ id: 'a' }), active({ id: 'b', version: 2 })]],
    ['two drafts', [version({ id: 'a' }), version({ id: 'b', version: 2 })]],
    [
      'repeated version',
      [version({ id: 'a', status: 'superseded' }), version({ id: 'b', version: 1 })],
    ],
    ['repeated id', [version({ id: 'a', status: 'superseded' }), version({ id: 'a', version: 2 })]],
    ['active without effectiveFrom', [active({ id: 'a', effectiveFrom: null })]],
  ];

  it.each(malformed)('%s → corruptHistory for both mutators', (_n, h) => {
    deepFreeze(h);
    expect(save(h, A, 'new')).toEqual({ ok: false, error: 'corruptHistory' });
    expect(activate(h, A, 'b')).toEqual({ ok: false, error: 'corruptHistory' });
    expect(activate(h, A, 'zzz')).toEqual({ ok: false, error: 'corruptHistory' });
    // the other person is unaffected
    const theirs = h.map((v) => ({ ...v, personId: B }));
    expect(save(theirs, A, 'new').ok).toBe(true);
  });

  it('activeVersion returns the single active, or null for none or two', () => {
    expect(activeVersion([], A)).toBeNull();
    const one = active({ id: 'a' });
    expect(activeVersion([version({ id: 'd', version: 2 }), one], A)).toBe(one);
    expect(activeVersion([one], B)).toBeNull();
    expect(activeVersion([one, active({ id: 'b', version: 2 })], A)).toBeNull();
    expect(activeVersion([one, active({ id: 'b', personId: B })], A)).toBe(one);
  });
});

describe('immutability (AC6)', () => {
  it('frozen inputs never throw and are unchanged; failures return no versions', () => {
    fc.assert(
      fc.property(validPlanArb, fc.boolean(), (c, valid) => {
        const content = deepFreeze(valid ? c : { ...c, tolerance: { pct: 1 } });
        const h = deepFreeze(activeAndDraft());
        const snap = copy(h);
        const input = deepFreeze({ id: 'n', content, source: 'claude' as const, at: T2 });
        const contentSnap = copy(content);
        const results = [
          saveDraft(h, A, input),
          saveDraft(h, B, input),
          activateDraft(
            h,
            A,
            deepFreeze({ draftId: `${A}-2`, effectiveFrom: '2026-01-01', at: T2 }),
          ),
          activateDraft(
            h,
            A,
            deepFreeze({ draftId: `${A}-2`, effectiveFrom: '2026-03-01', at: T2 }),
          ),
        ];
        expect(h).toEqual(snap);
        expect(content).toEqual(contentSnap);
        for (const r of results)
          if (!r.ok)
            expect(Object.keys(r).every((k) => ['ok', 'error', 'issues'].includes(k))).toBe(true);
      }),
      { numRuns: 50, seed: 2020 },
    );
  });
});

/** Ids of `person`'s versions matching `pred`. */
const idsOf = (h: VersionHistory, person: string, pred: (v: PlanRulesVersion) => boolean) =>
  h.filter((v) => v.personId === person && pred(v)).map((v) => v.id);
const pickOf = <T>(xs: readonly T[], n: number): T | undefined => xs[n % Math.max(1, xs.length)];

interface Step {
  readonly id: string;
  readonly at: string;
  readonly call: (h: VersionHistory) => VersionResult;
  /** `ok`, or the exact error the model predicts. */
  readonly expected: 'ok' | VersionError;
  /** Whether the op names a version of the other person. */
  readonly namesOther: boolean;
}

/** The test's own model of AC1-AC4: builds the call for `op` and predicts its outcome. */
function plan(h: VersionHistory, op: VersionOp, i: number): Step {
  const other = op.person === A ? B : A;
  const own = h.filter((v) => v.personId === op.person);
  const at = `2026-01-01T00:00:${String(i).padStart(2, '0')}.000Z`;
  const draft = own.find((v) => v.status === 'draft');
  const theirs = idsOf(h, other, () => true);
  if (op.kind === 'save') {
    const ownIds = own.map((v) => v.id);
    const named =
      op.id === 'own'
        ? pickOf(ownIds, op.pick)
        : op.id === 'other'
          ? pickOf(theirs, op.pick)
          : undefined;
    const id = named ?? `id-${String(i)}`;
    const namesOther = !ownIds.includes(id) && theirs.includes(id);
    const expected: Step['expected'] = namesOther
      ? 'personMismatch'
      : !op.valid
        ? 'invalid'
        : !draft && ownIds.includes(id)
          ? 'duplicateId'
          : 'ok';
    return {
      id,
      at,
      namesOther,
      expected,
      call: (x) => saveDraft(x, op.person, { id, content: op.content, source: op.source, at }),
    };
  }
  const nonDraft = idsOf(h, op.person, (v) => v.status !== 'draft');
  const candidates = {
    ownDraft: draft ? [draft.id] : [],
    ownNonDraft: nonDraft,
    other: theirs,
    unknown: [],
  }[op.target];
  const id = pickOf(candidates, op.pick) ?? `unknown-${String(i)}`;
  const current = own.find((v) => v.status === 'active');
  let expected: Step['expected'] = 'ok';
  if (theirs.includes(id)) expected = 'personMismatch';
  else if (!own.some((v) => v.id === id)) expected = 'notFound';
  else if (id !== draft?.id) expected = 'notDraft';
  else if (op.date === '2026-02-30') expected = 'badDate';
  else if (current?.effectiveFrom && op.date < current.effectiveFrom)
    expected = 'effectiveFromBeforeActive';
  return {
    id,
    at,
    namesOther: theirs.includes(id),
    expected,
    call: (x) => activateDraft(x, op.person, { draftId: id, effectiveFrom: op.date, at }),
  };
}

const IMMUTABLE = [
  'id',
  'personId',
  'version',
  'basedOn',
  'source',
  'createdAt',
  'effectiveFrom',
  'activatedAt',
] as const;
const ORDER = ['draft', 'active', 'superseded'];

/** Applies ops in order, checking every P6 invariant after each step. */
function runLifecycle(ops: readonly VersionOp[]): VersionHistory {
  let h: VersionHistory = deepFreeze([]);
  const frozenAt = new Map<string, string>();
  const statusOf = new Map<string, string>();
  const lastFrom = new Map<string, string>();
  ops.forEach((op, i) => {
    const step = plan(h, op, i);
    const before = h;
    const snap = copy(h);
    const r = step.call(h);
    expect(r.ok ? 'ok' : r.error).toBe(step.expected);
    expect(h).toEqual(snap);
    if (!r.ok) {
      expect(Object.keys(r).every((k) => ['ok', 'error', 'issues'].includes(k))).toBe(true);
      return;
    }
    h = deepFreeze(r.value.history);
    // every version's content is valid (unchanged ones were checked when they changed)
    for (const v of r.value.changed) expect(validatePlanRules(v.content).ok).toBe(true);
    // changed holds only the acting person's versions; others are the same objects
    expect(r.value.changed.every((v) => v.personId === op.person)).toBe(true);
    for (const v of before) if (v.personId !== op.person) expect(h).toContain(v);
    // nothing disappears; new versions are appended
    expect(h.slice(0, before.length).map((v) => v.id)).toEqual(before.map((v) => v.id));
    for (const p of [A, B]) {
      const mine = h.filter((v) => v.personId === p);
      const act = mine.filter((v) => v.status === 'active');
      const drafts = mine.filter((v) => v.status === 'draft');
      expect(act.length).toBeLessThanOrEqual(1);
      expect(drafts.length).toBeLessThanOrEqual(1);
      for (const v of act) expect(v.effectiveFrom !== null && v.activatedAt !== null).toBe(true);
      for (const v of drafts) expect(v.effectiveFrom === null && v.activatedAt === null).toBe(true);
      const nums = mine.map((v) => v.version);
      expect(nums).toEqual([...nums].sort((a, b) => a - b));
      expect(new Set(nums).size).toBe(nums.length);
      expect(drafts[0]?.basedOn ?? null).toBe(drafts[0] ? (act[0]?.version ?? null) : null);
      const a = act[0];
      if (a?.effectiveFrom && lastFrom.get(`${p}:id`) !== a.id) {
        expect(a.effectiveFrom >= (lastFrom.get(p) ?? '')).toBe(true);
        lastFrom.set(p, a.effectiveFrom);
        lastFrom.set(`${p}:id`, a.id);
      }
    }
    for (const v of h) {
      const prev = statusOf.get(v.id);
      if (prev) expect(ORDER.indexOf(v.status)).toBeGreaterThanOrEqual(ORDER.indexOf(prev));
      statusOf.set(v.id, v.status);
      if (v.status !== 'draft') {
        const snapshot = JSON.stringify([IMMUTABLE.map((k) => v[k]), v.content]);
        expect(frozenAt.get(v.id) ?? snapshot).toBe(snapshot);
        frozenAt.set(v.id, snapshot);
      }
    }
  });
  return h;
}

describe('P6 lifecycle (AC1-AC7, privacy)', () => {
  it('keeps every invariant under random save/activate ops by two people', () => {
    fc.assert(
      fc.property(fc.array(versionOpArb, { maxLength: 25 }), (ops) => {
        runLifecycle(ops);
      }),
      runs,
    );
  }, 60_000);
});

describe('P6b non-interference (privacy)', () => {
  it("an op by p-a that names no p-b version ignores p-b's versions, even malformed", () => {
    const arb = fc.tuple(
      fc.array(versionOpArb, { maxLength: 15 }),
      versionOpArb.map((op): VersionOp => ({ ...op, person: A })),
    );
    fc.assert(
      fc.property(arb, ([ops, op]) => {
        const h = runLifecycle(ops);
        const step = plan(h, op, 99);
        fc.pre(!step.namesOther);
        const mineOnly = h.filter((v) => v.personId === A);
        const theirActive = h.find((v) => v.personId === B && v.status === 'active');
        const broken = theirActive ? [...h, { ...theirActive, id: 'dup' }] : h;
        const outcome = (r: VersionResult) => (r.ok ? r.value.changed : r);
        const alone = outcome(step.call(mineOnly));
        expect(outcome(step.call(h))).toEqual(alone);
        expect(outcome(step.call(deepFreeze(broken)))).toEqual(alone);
      }),
      { numRuns: 200, seed: 2023 },
    );
  }, 60_000);

  it('issues never echo plan text', () => {
    const r = save([], A, 'v1', { ...SYNTHETIC_PLAN, notes: '§\u0000§' });
    expect(JSON.stringify(r)).not.toContain('§');
  });
});
