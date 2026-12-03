/**
 * Predicate ASTs over the probe columns (012 property suite). Each AST compiles both to a
 * `where` callback for scopedDb and to a JS model with SQL three-valued logic, so the property
 * tests compare the database against an independent oracle.
 */
import fc from 'fast-check';
import type { SQL } from 'drizzle-orm';
import type { Ops } from '../scoped.ts';
import type { PgColumn } from 'drizzle-orm/pg-core';

export interface ProbeRow {
  label: string;
  qty: number;
  flag: boolean | null;
}

export type Pred =
  | { op: 'eq' | 'ne' | 'gt' | 'gte' | 'lt' | 'lte'; col: 'qty'; v: number }
  | { op: 'eq' | 'ne'; col: 'label'; v: string }
  | { op: 'eq' | 'ne'; col: 'flag'; v: boolean }
  | { op: 'inArray'; col: 'qty'; vs: number[] }
  | { op: 'isNull' | 'isNotNull'; col: 'flag' }
  | { op: 'like'; col: 'label'; pattern: string }
  | { op: 'and' | 'or'; args: Pred[] }
  | { op: 'not'; arg: Pred };

/** The probe columns both probe tables share; a `where` over them fits either table. */
export interface ProbeCols {
  label: PgColumn;
  qty: PgColumn;
  flag: PgColumn;
}
export type ProbeWhere = (cols: ProbeCols, ops: Ops) => SQL | undefined;

export const arbLabel = fc.string({
  unit: fc.constantFrom('a', 'b', 'c'),
  minLength: 1,
  maxLength: 3,
});
export const arbQty = fc.integer({ min: -3, max: 3 });
export const arbFlag = fc.option(fc.boolean(), { nil: null });

export const arbProbeRow: fc.Arbitrary<ProbeRow> = fc.record({
  label: arbLabel,
  qty: arbQty,
  flag: arbFlag,
});

const leaf: fc.Arbitrary<Pred> = fc.oneof(
  fc.record({
    op: fc.constantFrom('eq', 'ne', 'gt', 'gte', 'lt', 'lte' as const),
    col: fc.constant('qty' as const),
    v: arbQty,
  }),
  fc.record({
    op: fc.constantFrom('eq', 'ne' as const),
    col: fc.constant('label' as const),
    v: arbLabel,
  }),
  fc.record({
    op: fc.constantFrom('eq', 'ne' as const),
    col: fc.constant('flag' as const),
    v: fc.boolean(),
  }),
  fc.record({
    op: fc.constant('inArray' as const),
    col: fc.constant('qty' as const),
    vs: fc.array(arbQty, { minLength: 1, maxLength: 3 }),
  }),
  fc.record({
    op: fc.constantFrom('isNull', 'isNotNull' as const),
    col: fc.constant('flag' as const),
  }),
  fc.record({
    op: fc.constant('like' as const),
    col: fc.constant('label' as const),
    pattern: fc.string({ unit: fc.constantFrom('a', 'b', '%', '_'), minLength: 1, maxLength: 4 }),
  }),
);

function predOfDepth(depth: number): fc.Arbitrary<Pred> {
  if (depth <= 1) return leaf;
  const sub = predOfDepth(depth - 1);
  return fc.oneof(
    { weight: 2, arbitrary: leaf },
    {
      weight: 1,
      arbitrary: fc.record({
        op: fc.constantFrom('and', 'or' as const),
        args: fc.array(sub, { minLength: 1, maxLength: 3 }),
      }),
    },
    { weight: 1, arbitrary: fc.record({ op: fc.constant('not' as const), arg: sub }) },
  );
}

/** Predicate ASTs of depth ≤ 3. */
export const arbPred: fc.Arbitrary<Pred> = predOfDepth(3);

export function compile(p: Pred): (cols: ProbeCols, ops: Ops) => SQL {
  return (cols, ops) => {
    const go = (q: Pred): SQL => {
      switch (q.op) {
        case 'and':
        case 'or': {
          const parts = q.args.map(go);
          const out = q.op === 'and' ? ops.and(...parts) : ops.or(...parts);
          if (!out) throw new Error('empty combinator');
          return out;
        }
        case 'not':
          return ops.not(go(q.arg));
        case 'inArray':
          return ops.inArray(cols.qty, q.vs);
        case 'isNull':
          return ops.isNull(cols.flag);
        case 'isNotNull':
          return ops.isNotNull(cols.flag);
        case 'like':
          return ops.like(cols.label, q.pattern);
        default:
          if (q.col === 'qty') return ops[q.op](cols.qty, q.v);
          if (q.col === 'label') return ops[q.op](cols.label, q.v);
          return ops[q.op](cols.flag, q.v);
      }
    };
    return go(p);
  };
}

type Tri = boolean | null;

function likeRegex(pattern: string): RegExp {
  // Patterns use only a, b, % and _ (see arbPred), so a regex rewrite is exact.
  const body = pattern.replaceAll('%', '.*').replaceAll('_', '.');
  return new RegExp(`^${body}$`, 's');
}

function cmp(
  op: 'eq' | 'ne' | 'gt' | 'gte' | 'lt' | 'lte',
  a: number | string | boolean,
  b: typeof a,
) {
  switch (op) {
    case 'eq':
      return a === b;
    case 'ne':
      return a !== b;
    case 'gt':
      return a > b;
    case 'gte':
      return a >= b;
    case 'lt':
      return a < b;
    case 'lte':
      return a <= b;
  }
}

/** SQL three-valued evaluation of `p` on `row`. */
export function evaluate(p: Pred, row: ProbeRow): Tri {
  switch (p.op) {
    case 'and': {
      const vs = p.args.map((a) => evaluate(a, row));
      if (vs.includes(false)) return false;
      return vs.includes(null) ? null : true;
    }
    case 'or': {
      const vs = p.args.map((a) => evaluate(a, row));
      if (vs.includes(true)) return true;
      return vs.includes(null) ? null : false;
    }
    case 'not': {
      const v = evaluate(p.arg, row);
      return v === null ? null : !v;
    }
    case 'inArray':
      return p.vs.includes(row.qty);
    case 'isNull':
      return row.flag === null;
    case 'isNotNull':
      return row.flag !== null;
    case 'like':
      return likeRegex(p.pattern).test(row.label);
    default: {
      const value = row[p.col];
      return value === null ? null : cmp(p.op, value, p.v);
    }
  }
}

export function matches(p: Pred | undefined, row: ProbeRow): boolean {
  return p === undefined || evaluate(p, row) === true;
}
