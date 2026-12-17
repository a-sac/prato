/**
 * Spec 022 AC3 and P3: the strict boundary parse of a plan draft. Synthetic plans only (020's
 * arbitraries); issue paths use 020's syntax and never echo plan text or key names.
 */
import { fromDraftInput, validatePlanRules, type PlanDraftInput } from '@prato/domain';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  SYNTHETIC_PLAN,
  toDraftInput,
  validDraftArb,
} from '../../../../packages/domain/test/arbitraries/plan-rules.ts';
import { MAX_PARSE_ISSUES, parsePlanDraft, parsePlanEdit } from './parse.ts';

const runs = { numRuns: 200, seed: 2024 };
const DRAFT = toDraftInput(SYNTHETIC_PLAN);

/** A deep, plain copy through JSON (what MCP delivers). */
const json = (v: unknown): unknown => JSON.parse(JSON.stringify(v));

function issuesOf(raw: unknown) {
  const r = parsePlanDraft(raw);
  if (r.ok) throw new Error('expected invalid');
  expect(r.error).toBe('invalid');
  return r;
}

/** Every object path in a JSON value, in 020's path syntax ('' is the root). */
function objectPaths(v: unknown, p = ''): string[] {
  if (Array.isArray(v)) return v.flatMap((x, i) => objectPaths(x, `${p}[${String(i)}]`));
  if (v && typeof v === 'object')
    return [
      p,
      ...Object.entries(v).flatMap(([k, x]) => objectPaths(x, p === '' ? k : `${p}.${k}`)),
    ];
  return [];
}

/** Every leaf (non-container) path. */
function leafPaths(v: unknown, p = ''): string[] {
  if (Array.isArray(v)) return v.flatMap((x, i) => leafPaths(x, `${p}[${String(i)}]`));
  if (v && typeof v === 'object')
    return Object.entries(v).flatMap(([k, x]) => leafPaths(x, p === '' ? k : `${p}.${k}`));
  return [p];
}

/** Sets `value` at an object or leaf `path` (020 syntax) of a JSON copy. */
function edit(root: unknown, path: string, f: (v: unknown) => unknown): unknown {
  const copy = json(root);
  const keys = [...path.matchAll(/[^.[\]]+/g)].map(([k]) => (/^\d+$/.test(k) ? Number(k) : k));
  if (keys.length === 0) return f(copy);
  let at = copy as Record<string | number, unknown>;
  for (const k of keys.slice(0, -1)) at = at[k] as Record<string | number, unknown>;
  const last = keys.at(-1) ?? '';
  at[last] = f(at[last]);
  return copy;
}

describe('parsePlanDraft (AC3)', () => {
  it('accepts the hand-written draft', () => {
    expect(parsePlanDraft(json(DRAFT))).toEqual({ ok: true, value: DRAFT });
  });

  it('normalises CRLF in notes to LF', () => {
    const r = parsePlanDraft({ ...DRAFT, notes: 'a\r\nb' });
    expect(r.ok && r.value.notes).toBe('a\nb');
  });

  it.each([
    ['root status', { ...DRAFT, status: 'active' }, ''],
    ['root version', { ...DRAFT, version: 3 }, ''],
    ['root personId', { ...DRAFT, personId: 'x' }, ''],
    [
      'equivalent foodId',
      edit(DRAFT, 'groups[0].equivalents[0]', (e) => ({ ...(e as object), foodId: 'f' })),
      'groups[0].equivalents[0]',
    ],
    [
      'target source',
      edit(DRAFT, 'daily.rest.kcal', (t) => ({ ...(t as object), source: 'derived' })),
      'daily.rest.kcal',
    ],
    [
      'target reviewStatus',
      edit(DRAFT, 'daily.rest.kcal', (t) => ({ ...(t as object), reviewStatus: 'pending' })),
      'daily.rest.kcal',
    ],
    [
      'target method',
      edit(DRAFT, 'daily.rest.kcal', (t) => ({ ...(t as object), method: 'x' })),
      'daily.rest.kcal',
    ],
    [
      'wrong type',
      edit(DRAFT, 'slots[1].exchanges[0].portions', () => '2'),
      'slots[1].exchanges[0].portions',
    ],
    ['non-array', edit(DRAFT, 'groups', () => ({})), 'groups'],
    ['unknown slot kind', edit(DRAFT, 'slots[0].kind', () => 'brunch'), 'slots[0].kind'],
    ['missing daily', { ...DRAFT, daily: undefined }, 'daily'],
    [
      'estimated not boolean',
      edit(DRAFT, 'daily.rest.kcal', (t) => ({ ...(t as object), estimated: 'yes' })),
      'daily.rest.kcal.estimated',
    ],
  ])('rejects %s as badShape at its path', (_name, raw, path) => {
    const r = issuesOf(json(raw));
    expect(r.issues).toContainEqual({ code: 'badShape', path });
    expect(new Set(r.issues.map((i) => i.code))).toEqual(new Set(['badShape']));
  });

  it.each([NaN, Infinity, -Infinity])('rejects the non-finite number %s', (n) => {
    const raw = edit(DRAFT, 'tolerance.pct', () => n);
    expect(issuesOf(raw).issues).toEqual([{ code: 'badShape', path: 'tolerance.pct' }]);
  });

  it('rejects non-objects at the root', () => {
    for (const raw of [null, 1, 'x', [], undefined]) {
      expect(issuesOf(raw).issues).toEqual([{ code: 'badShape', path: '' }]);
    }
  });

  it('caps issues at 25 and counts the rest', () => {
    const groups = Array.from({ length: 40 }, () => ({ id: 1, name: 'x', equivalents: [] }));
    const r = issuesOf({ ...(json(DRAFT) as object), groups });
    expect(r.issues).toHaveLength(MAX_PARSE_ISSUES);
    expect(r.more).toBe(15);
    expect(r.issues[0]).toEqual({ code: 'badShape', path: 'groups[0].id' });
  });

  it('never echoes plan text or unknown key names', () => {
    const marked = {
      ...DRAFT,
      '§key': 1,
      notes: 7,
      groups: [{ id: '§', name: 2, equivalents: '§' }],
    };
    const r = issuesOf(json(marked));
    expect(JSON.stringify(r)).not.toContain('§');
    for (const i of r.issues) expect(Object.keys(i).sort()).toEqual(['code', 'path']);
  });

  it('defers bounds to 020: shape-valid but out-of-bounds input parses', () => {
    const raw = edit(DRAFT, 'daily.rest.kcal', () => ({ min: 500, max: 500 }));
    const r = parsePlanDraft(raw);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const v = validatePlanRules(fromDraftInput(r.value));
    expect(v.errors).toContainEqual({
      code: 'outOfBounds',
      path: 'daily.rest.kcal.min',
      params: { min: 800, max: 6000 },
    });
  });
});

describe('P3: shape round-trip', () => {
  it('accepts every valid draft (as JSON) and yields a deep-equal input', () => {
    fc.assert(
      fc.property(validDraftArb, (d) => {
        const r = parsePlanDraft(json(d));
        expect(r).toEqual({ ok: true, value: d });
      }),
      runs,
    );
  });

  it('one unknown key on any object is badShape at that object', () => {
    fc.assert(
      fc.property(
        validDraftArb,
        fc.nat(),
        fc.constantFrom('status', 'foodId', 'x'),
        (d, pick, key) => {
          const paths = objectPaths(json(d));
          const path = paths[pick % paths.length] ?? '';
          const raw = edit(d, path, (o) => ({ ...(o as object), [key]: 1 }));
          const r = issuesOf(raw);
          expect(r.issues).toContainEqual({ code: 'badShape', path });
        },
      ),
      runs,
    );
  });

  it('one wrong type at any leaf is badShape at that leaf', () => {
    fc.assert(
      fc.property(validDraftArb, fc.nat(), (d, pick) => {
        const paths = leafPaths(json(d));
        const path = paths[pick % paths.length] ?? '';
        const raw = edit(d, path, (v) => (typeof v === 'string' ? 1 : 'x'));
        const r = issuesOf(raw);
        // A wrong `kind` discriminator is reported at the rule's `kind`.
        expect(r.issues).toContainEqual({ code: 'badShape', path });
      }),
      runs,
    );
  });
});

describe('typing', () => {
  it('the parsed value is a PlanDraftInput', () => {
    const r = parsePlanDraft(json(DRAFT));
    const v: PlanDraftInput | undefined = r.ok ? r.value : undefined;
    expect(v).toBeDefined();
  });
});

describe('parsePlanEdit (spec 023 AC8)', () => {
  const slot = DRAFT.slots[0];
  const ok = (body: unknown) => {
    const r = parsePlanEdit(json(body));
    if (!r.ok) throw new Error(JSON.stringify(r.issues));
    return r.value;
  };
  const bad = (body: unknown) => {
    const r = parsePlanEdit(body);
    if (r.ok) throw new Error('expected invalid');
    expect(new Set(r.issues.map((i) => i.code))).toEqual(new Set(['badShape']));
    return r;
  };

  it('accepts every edit kind with a null or a full expect', () => {
    const expect_ = { version: 2, rev: '2026-01-02T10:00:00.000Z' };
    for (const edit of [
      { kind: 'slot', index: 0, item: slot },
      { kind: 'slot', index: null, item: slot },
      { kind: 'slot', index: 1, item: null },
      { kind: 'group', index: 0, item: DRAFT.groups[0] },
      { kind: 'rule', index: null, item: { kind: 'note', id: 'r9', text: 'Nota' } },
      { kind: 'rule', index: 0, item: null },
      { kind: 'daily', daily: DRAFT.daily },
      { kind: 'general', tolerancePct: 10, notes: null },
      { kind: 'general', tolerancePct: null, notes: 'Beber agua' },
    ]) {
      expect(ok({ expect: null, edit })).toEqual({ expect: null, edit });
      expect(ok({ expect: expect_, edit })).toEqual({ expect: expect_, edit });
    }
  });

  it('normalises CRLF in general and slot notes', () => {
    const v = ok({ expect: null, edit: { kind: 'general', tolerancePct: null, notes: 'a\r\nb' } });
    expect(v.edit).toEqual({ kind: 'general', tolerancePct: null, notes: 'a\nb' });
  });

  it.each([
    [
      'personId at the root',
      { expect: null, edit: { kind: 'daily', daily: DRAFT.daily }, personId: 'x' },
      '',
    ],
    [
      'personId in expect',
      {
        expect: { version: 1, rev: 'r', personId: 'x' },
        edit: { kind: 'daily', daily: DRAFT.daily },
      },
      'expect',
    ],
    [
      'personId in the edit',
      { expect: null, edit: { kind: 'daily', daily: DRAFT.daily, personId: 'x' } },
      'edit',
    ],
    ['missing expect', { edit: { kind: 'daily', daily: DRAFT.daily } }, 'expect'],
    ['missing edit', { expect: null }, 'edit'],
    ['unknown kind', { expect: null, edit: { kind: 'status', status: 'active' } }, 'edit.kind'],
    [
      'fractional index',
      { expect: null, edit: { kind: 'slot', index: 0.5, item: null } },
      'edit.index',
    ],
    [
      'wrong item shape',
      { expect: null, edit: { kind: 'slot', index: 0, item: { ...slot, kind: 'brunch' } } },
      'edit.item.kind',
    ],
    [
      'target source',
      {
        expect: null,
        edit: { kind: 'daily', daily: { rest: { kcal: { min: 1, max: 2, source: 'derived' } } } },
      },
      'edit.daily.rest.kcal',
    ],
    [
      'non-finite tolerance',
      { expect: null, edit: { kind: 'general', tolerancePct: 'x', notes: null } },
      'edit.tolerancePct',
    ],
    [
      'version not an integer',
      { expect: { version: 1.5, rev: 'r' }, edit: { kind: 'daily', daily: DRAFT.daily } },
      'expect.version',
    ],
  ])('rejects %s as badShape at its path', (_n, body, path) => {
    expect(bad(json(body)).issues).toContainEqual({ code: 'badShape', path });
  });

  it('rejects non-objects at the root', () => {
    for (const raw of [null, 1, 'x', [], undefined]) {
      expect(bad(raw).issues).toEqual([{ code: 'badShape', path: '' }]);
    }
  });

  it('caps issues at 25 and never echoes text', () => {
    const groups = Array.from({ length: 40 }, () => ({ id: 1, name: '§', equivalents: [] }));
    const r = bad({
      expect: null,
      edit: { kind: 'group', index: null, item: { id: '§', name: 1, equivalents: groups } },
    });
    expect(r.issues.length).toBeLessThanOrEqual(MAX_PARSE_ISSUES);
    expect(JSON.stringify(r)).not.toContain('§');
  });
});
