/**
 * Synthetic row generators for every production scoped table (012 AC6, property P7). Typed by the
 * registry, so classifying a new `person` or shared `household` table without an entry here fails
 * typecheck, and P7 covers it automatically.
 */
import { defaultHouseholdContext, defaultPersonContext } from '@prato/domain';
import fc from 'fast-check';
import type { PgTable } from 'drizzle-orm/pg-core';
import type { PersonTableName, ScopedTableName, SharedTableName } from '../scope.ts';
import type { InsertValues, PROD_REGISTRY, UpdateSet } from '../scoped.ts';

export interface RowArbitrary<T extends PgTable> {
  insert: fc.Arbitrary<InsertValues<T>>;
  update: fc.Arbitrary<UpdateSet<T>>;
  /** Rows allowed per scope owner by unique constraints; `null` when unbounded. */
  maxPerScope: number | null;
}

type Person = (typeof PROD_REGISTRY)['person'];
type Shared = (typeof PROD_REGISTRY)['shared'];

type ArbitraryFor<N extends ScopedTableName> = N extends PersonTableName
  ? RowArbitrary<Person[N]>
  : N extends SharedTableName
    ? RowArbitrary<Shared[N]>
    : never;

export const ROW_ARBITRARIES: { [N in ScopedTableName]: ArbitraryFor<N> } = {
  nutrition_profile: {
    insert: fc.constant({}),
    update: fc
      .date({
        min: new Date('2020-01-01T00:00:00Z'),
        max: new Date('2030-01-01T00:00:00Z'),
        noInvalidDate: true,
      })
      .map((createdAt) => ({ createdAt })),
    maxPerScope: 1,
  },
  recipe: {
    // Unique name_key per household (partial index), so one row per scope; the update leaves the
    // unique columns alone so it cannot collide.
    insert: fc.record({
      content: fc.constant({ v: 1, name: 'Receita sintetica' }),
      nameKey: fc.constant('receita sintetica'),
    }),
    update: fc.integer({ min: 1, max: 1000 }).map((rev) => ({ rev })),
    maxPerScope: 1,
  },
  // 029b: one context document per scope key; `doc` from the synthetic domain defaults.
  person_context: {
    insert: fc.record({ doc: fc.constant(defaultPersonContext()), rev: fc.nat({ max: 1000 }) }),
    update: fc.nat({ max: 1000 }).map((rev) => ({ rev })),
    maxPerScope: 1,
  },
  // 022: synthetic drafts only (one open draft per person, so one row per scope); content is any
  // object, the DB does not validate it.
  plan_rules_version: {
    insert: fc.record({
      version: fc.integer({ min: 1, max: 1000 }),
      status: fc.constant('draft' as const),
      source: fc.constantFrom('pdf', 'images', 'manual', 'claude' as const),
      content: fc.constant({ groups: [], slots: [], daily: { rest: {} }, rules: [] }),
    }),
    update: fc
      .constantFrom('pdf', 'images', 'manual', 'claude' as const)
      .map((source) => ({ source })),
    maxPerScope: 1,
  },
  household_context: {
    insert: fc.record({
      doc: fc.constantFrom(defaultHouseholdContext([]), defaultHouseholdContext(['m-a', 'm-b'])),
      rev: fc.nat({ max: 1000 }),
    }),
    update: fc.record({ doc: fc.constant(defaultHouseholdContext(['m-a'])), rev: fc.nat() }),
    maxPerScope: 1,
  },
};
