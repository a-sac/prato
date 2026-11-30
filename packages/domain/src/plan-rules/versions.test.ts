import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { addDays } from '../dates';
import { SYNTHETIC_PLAN, deepFreeze, validPlanArb } from '../../test/arbitraries/plan-rules';
import type { PlanRulesContent, PlanRulesVersion } from './types';
import { activateDraft, activeVersion, saveDraft, type VersionHistory } from './versions';
import * as api from './index';

const A = 'person-a';
const B = 'person-b';
const T0 = '2027-01-01T10:00:00.000Z';
const T1 = '2027-01-02T10:00:00.000Z';
const BAD: PlanRulesContent = { ...SYNTHETIC_PLAN, tolerance: { pct: 0.5 } };
const OTHER: PlanRulesContent = { ...SYNTHETIC_PLAN, notes: 'Outra nota' };

function ok<T>(r: { ok: true; value: T } | { ok: false; error: string }): T {
  if (!r.ok) throw new Error(`expected ok, got ${r.error}`);
  return r.value;
}

const save = (h: VersionHistory, p: string, id: string, content = SYNTHETIC_PLAN, at = T0) =>
  saveDraft(h, p, { id, content, source: 'manual', at });
const activate = (
  h: VersionHistory,
  p: string,
  draftId: string,
  effectiveFrom = '2027-01-04',
  at = T1,
) => activateDraft(h, p, { draftId, effectiveFrom, at });

describe('saveDraft (AC9)', () => {
  it('creates version 1 with basedOn null', () => {
    const { history, changed } = ok(save([], A, 'v1'));
    expect(history).toEqual([
      {
        id: 'v1',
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
      },
    ]);
    expect(changed).toEqual(history);
  });

  it('re-saving replaces the open draft, keeping id, number and createdAt', () => {
    const h1 = ok(save([], A, 'v1')).history;
    const { history, changed } = ok(
      saveDraft(h1, A, { id: 'v9', content: OTHER, source: 'pdf', at: T1 }),
    );
    expect(history).toHaveLength(1);
    expect(changed).toEqual([{ ...h1[0], content: OTHER, source: 'pdf', updatedAt: T1 }]);
    expect(history[0]?.id).toBe('v1');
  });

  it('a new draft after activation is based on the active version', () => {
    let h = ok(save([], A, 'v1')).history;
    h = ok(activate(h, A, 'v1')).history;
    const r = ok(save(h, A, 'v2', OTHER));
    expect(r.changed).toEqual([
      expect.objectContaining({ id: 'v2', version: 2, basedOn: 1, status: 'draft' }),
    ]);
    expect(r.history[0]).toBe(h[0]);
  });

  it('rejects invalid content with issues and changes nothing', () => {
    const h = ok(save([], A, 'v1')).history;
    const r = save(h, A, 'v2', BAD);
    expect(r).toEqual({
      ok: false,
      error: 'invalid',
      issues: [{ code: 'outOfBounds', path: 'tolerance.pct', params: { min: 0, max: 0.25 } }],
    });
  });

  it('rejects an id that already exists', () => {
    const h = ok(save([], B, 'v1')).history;
    expect(save(h, A, 'v1')).toEqual({ ok: false, error: 'duplicateId' });
  });
});

describe('activateDraft (AC10)', () => {
  it('activates the draft and supersedes the previous active, content unchanged', () => {
    let h = ok(save([], A, 'v1')).history;
    h = ok(activate(h, A, 'v1', '2027-01-04')).history;
    h = ok(save(h, A, 'v2', OTHER)).history;
    const { history, changed } = ok(activate(h, A, 'v2', '2027-02-01', '2027-01-30T08:00:00Z'));
    expect(changed).toEqual([
      expect.objectContaining({
        id: 'v2',
        status: 'active',
        activatedAt: '2027-01-30T08:00:00Z',
        effectiveFrom: '2027-02-01',
        content: OTHER,
      }),
      expect.objectContaining({
        id: 'v1',
        status: 'superseded',
        content: SYNTHETIC_PLAN,
        effectiveFrom: '2027-01-04',
      }),
    ]);
    expect(activeVersion(history, A)?.id).toBe('v2');
  });

  it('may backdate, but not before the current active', () => {
    let h = ok(save([], A, 'v1')).history;
    h = ok(activate(h, A, 'v1', '2027-01-10')).history;
    h = ok(save(h, A, 'v2')).history;
    expect(activate(h, A, 'v2', '2027-01-09')).toEqual({
      ok: false,
      error: 'effectiveFromBeforeActive',
    });
    expect(ok(activate(h, A, 'v2', '2027-01-10')).changed).toHaveLength(2);
  });

  it('fails with notFound, notDraft, badDate and invalid', () => {
    let h = ok(save([], A, 'v1')).history;
    expect(activate(h, A, 'nope')).toEqual({ ok: false, error: 'notFound' });
    expect(activate(h, A, 'v1', '2026-02-30')).toEqual({ ok: false, error: 'badDate' });
    expect(activate(h, A, 'v1', '2027-1-04')).toEqual({ ok: false, error: 'badDate' });
    const tampered = h.map((v) => ({ ...v, content: BAD }));
    expect(activate(tampered, A, 'v1')).toEqual(
      expect.objectContaining({
        ok: false,
        error: 'invalid',
        issues: expect.any(Array) as unknown,
      }),
    );
    h = ok(activate(h, A, 'v1')).history;
    expect(activate(h, A, 'v1')).toEqual({ ok: false, error: 'notDraft' });
  });

  it('only activateDraft produces an active version', () => {
    const exported = Object.keys(api).filter(
      (k) => typeof (api as Record<string, unknown>)[k] === 'function',
    );
    expect(exported).toEqual(
      expect.arrayContaining(['activateDraft', 'saveDraft', 'activeVersion', 'validatePlanRules']),
    );
    const h = ok(save([], A, 'v1')).history;
    expect(h.some((v) => v.status === 'active')).toBe(false);
  });
});

describe('privacy and corrupt history', () => {
  it('another person’s draft is personMismatch, with no changes', () => {
    const h = ok(save([], B, 'b1')).history;
    expect(activate(h, A, 'b1')).toEqual({ ok: false, error: 'personMismatch' });
    expect(activeVersion(ok(activate(h, B, 'b1')).history, A)).toBeNull();
  });

  it('numbers and drafts are per person', () => {
    let h = ok(save([], B, 'b1')).history;
    h = ok(activate(h, B, 'b1')).history;
    const r = ok(save(h, A, 'a1'));
    expect(r.changed[0]).toEqual(
      expect.objectContaining({ version: 1, basedOn: null, personId: A }),
    );
  });

  it('corruptHistory on two actives, two drafts or duplicate numbers', () => {
    const [v] = ok(save([], A, 'v1')).history;
    if (!v) throw new Error('no version');
    const twoDrafts = [v, { ...v, id: 'v2', version: 2 }];
    const twoActive = [
      { ...v, status: 'active' as const },
      { ...v, id: 'v2', version: 2, status: 'active' as const },
    ];
    const dupNum = [
      { ...v, status: 'superseded' as const },
      { ...v, id: 'v2' },
    ];
    for (const h of [twoDrafts, twoActive, dupNum]) {
      expect(save(h, A, 'v3')).toEqual({ ok: false, error: 'corruptHistory' });
      expect(activate(h, A, 'v2')).toEqual({ ok: false, error: 'corruptHistory' });
    }
    expect(ok(save(twoDrafts, B, 'b1')).changed).toHaveLength(1);
  });
});

type Op =
  | { kind: 'save'; person: string; valid: boolean; content: PlanRulesContent }
  | { kind: 'activate'; person: string; pick: number; days: number };

const opArb: fc.Arbitrary<Op> = fc.oneof(
  fc.record({
    kind: fc.constant('save' as const),
    person: fc.constantFrom(A, B),
    valid: fc.boolean(),
    content: validPlanArb,
  }),
  fc.record({
    kind: fc.constant('activate' as const),
    person: fc.constantFrom(A, B),
    pick: fc.nat(),
    days: fc.integer({ min: -30, max: 30 }),
  }),
);

describe('P6 lifecycle (AC9-AC11, privacy)', () => {
  it('keeps every invariant under random save/activate ops', () => {
    fc.assert(
      fc.property(fc.array(opArb, { maxLength: 25 }), (ops) => {
        let h: VersionHistory = deepFreeze([]);
        const frozen = new Map<string, string>();
        const statusOf = new Map<string, string>();
        const lastFrom = new Map<string, string>();
        ops.forEach((op, i) => {
          const at = `2027-01-01T00:00:${String(i).padStart(2, '0')}Z`;
          const before = h;
          let r;
          if (op.kind === 'save') {
            const content = op.valid ? op.content : BAD;
            r = saveDraft(h, op.person, { id: `id-${String(i)}`, content, source: 'claude', at });
            if (!op.valid)
              expect(r).toEqual(expect.objectContaining({ ok: false, error: 'invalid' }));
          } else {
            const target = h[op.pick % Math.max(1, h.length)];
            const from = addDays('2027-03-01', op.days);
            r = activateDraft(h, op.person, {
              draftId: target?.id ?? 'none',
              effectiveFrom: from,
              at,
            });
            if (target && target.personId !== op.person)
              expect(r).toEqual({ ok: false, error: 'personMismatch' });
          }
          if (!r.ok) {
            expect(h).toBe(before);
            return;
          }
          h = deepFreeze(r.value.history);
          for (const p of [A, B]) {
            const mine = h.filter((v) => v.personId === p);
            expect(mine.filter((v) => v.status === 'active').length).toBeLessThanOrEqual(1);
            expect(mine.filter((v) => v.status === 'draft').length).toBeLessThanOrEqual(1);
            const nums = mine.map((v) => v.version);
            expect(new Set(nums).size).toBe(nums.length);
            const act = activeVersion(h, p);
            if (act?.effectiveFrom && act.id !== statusOf.get(`active:${p}`)) {
              const prev = lastFrom.get(p);
              if (prev) expect(act.effectiveFrom >= prev).toBe(true);
              lastFrom.set(p, act.effectiveFrom);
              statusOf.set(`active:${p}`, act.id);
            }
          }
          const order = ['draft', 'active', 'superseded'];
          for (const v of h) {
            const prev = statusOf.get(v.id);
            if (prev) expect(order.indexOf(v.status)).toBeGreaterThanOrEqual(order.indexOf(prev));
            statusOf.set(v.id, v.status);
            if (v.status !== 'draft') {
              const snap = JSON.stringify(v.content);
              expect(frozen.get(v.id) ?? snap).toBe(snap);
              frozen.set(v.id, snap);
            }
          }
          const ver = (v: PlanRulesVersion) => v.version;
          const changedIds = new Set(r.value.changed.map((v) => v.id));
          expect(h.filter((v) => !changedIds.has(v.id))).toEqual(
            before.filter((v) => !changedIds.has(v.id)),
          );
          expect(r.value.changed.map(ver).every((n) => n >= 1)).toBe(true);
        });
      }),
      { numRuns: 200, seed: 2022 },
    );
  });
});
