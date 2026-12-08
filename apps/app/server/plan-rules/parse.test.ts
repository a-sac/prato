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
import { MAX_PARSE_ISSUES, parsePlanDraft } from './parse.ts';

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
