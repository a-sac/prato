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
import type { TestDb } from './pglite.ts';

export interface RowArbitrary<T extends PgTable> {
  insert: fc.Arbitrary<InsertValues<T>>;
  update: fc.Arbitrary<UpdateSet<T>>;
  /** Rows allowed per scope owner by unique constraints; `null` when unbounded. */
  maxPerScope: number | null;
  /**
   * Parent rows a child table needs (a composite FK to the same owner): creates them for `owner`
   * (the scope value) with trusted SQL and returns column overrides for that owner's inserts.
   */
  parentFor?: (t: TestDb, owner: string) => Promise<Partial<InsertValues<T>>>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const P7_SPEC = { name: 'Suplemento P7', timing: { at: 'anytime' }, frequency: { kind: 'daily' } };

type Person = (typeof PROD_REGISTRY)['person'];
type Shared = (typeof PROD_REGISTRY)['shared'];

type ArbitraryFor<N extends ScopedTableName> = N extends PersonTableName
  ? RowArbitrary<Person[N]>
  : N extends SharedTableName
    ? RowArbitrary<Shared[N]>
    : never;

/** A store of household `owner` for child-table parents (trusted SQL). */
async function storeParent(t: TestDb, owner: string): Promise<string> {
  if (!UUID.test(owner)) throw new Error('owner must be a uuid');
  const [row] = await t.query<{ id: string }>(
    `insert into store (household_id, name, name_key) values ('${owner}', 'Pai P7', 'pai p7')
     on conflict (household_id, name_key) do update set name = store.name returning id`,
  );
  if (!row) throw new Error('no parent row');
  return row.id;
}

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
  // 041c: one row per item key per household; the update leaves the key alone.
  household_product: {
    insert: fc.record({ itemKey: fc.constant('food:arroz-cru'), freq: fc.constant(0) }),
    update: fc.integer({ min: 0, max: 100 }).map((freq) => ({ freq })),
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
  // 025f: synthetic items; one active name key per person, so one row per scope.
  supplement: {
    insert: fc.record({
      spec: fc.constant(P7_SPEC),
      nameKey: fc.constant('suplemento p7'),
      source: fc.constantFrom('dietitian', 'otherProfessional', 'self' as const),
    }),
    update: fc
      .constantFrom('dietitian', 'otherProfessional', 'self' as const)
      .map((source) => ({ source })),
    maxPerScope: 1,
  },
  // 025f: a log needs its owner's own item (composite FK); one log per item per day.
  supplement_log: {
    insert: fc.record({
      supplementId: fc.constant('00000000-0000-4000-8000-000000000000'),
      takenOn: fc.constantFrom('2026-03-01', '2026-03-02'),
      status: fc.constantFrom('taken', 'skipped' as const),
      source: fc.constantFrom('app', 'claude' as const),
    }),
    update: fc.constantFrom('taken', 'skipped' as const).map((status) => ({ status })),
    maxPerScope: 1,
    parentFor: async (t, owner) => {
      if (!UUID.test(owner)) throw new Error('owner must be a uuid');
      const [row] = await t.query<{ id: string }>(
        `insert into supplement (person_id, spec, name_key, source)
         values ('${owner}', '${JSON.stringify(P7_SPEC)}', 'p7 parent', 'self')
         on conflict (person_id, name_key) where stopped_on is null
         do update set name_key = excluded.name_key returning id`,
      );
      if (!row) throw new Error('no parent row');
      return { supplementId: row.id };
    },
  },
  // 033: one person doc per week and member; the parent week is the owner's household's.
  week_plan_person: {
    insert: fc.record({
      weekPlanId: fc.constant('00000000-0000-4000-8000-000000000000'),
      doc: fc.constant({ v: 1, meals: [], servings: [], ruleShort: [] }),
      rev: fc.nat({ max: 1000 }),
    }),
    update: fc.nat({ max: 1000 }).map((rev) => ({ rev })),
    maxPerScope: 1,
    parentFor: async (t, owner) => {
      if (!UUID.test(owner)) throw new Error('owner must be a uuid');
      const [row] = await t.query<{ id: string }>(
        `insert into week_plan (household_id, start, doc)
         select household_id, '2026-03-02', '{}' from person where id = '${owner}'
         on conflict (household_id, start) do update set rev = week_plan.rev returning id`,
      );
      if (!row) throw new Error('no parent row');
      return { weekPlanId: row.id };
    },
  },
  // 025b1: synthetic fixed-point values; one entry per person and day, so one row per scope.
  body_measurement: {
    insert: fc.record({
      measuredOn: fc.constantFrom('2026-03-01', '2026-03-02'),
      weightG: fc.integer({ min: 300, max: 2500 }).map((x) => x * 100),
      bodyFatPermille: fc.option(fc.integer({ min: 30, max: 600 }), { nil: null }),
      waistMm: fc.option(
        fc.integer({ min: 80, max: 400 }).map((x) => x * 5),
        { nil: null },
      ),
      source: fc.constantFrom('app', 'claude' as const),
    }),
    update: fc.integer({ min: 300, max: 2500 }).map((x) => ({ weightG: x * 100 })),
    maxPerScope: 1,
  },
  // 025b1: one profile per person; the update leaves the training-day consistency alone.
  estimate_profile: {
    insert: fc.record({
      sex: fc.constantFrom('female', 'male' as const),
      birthYear: fc.integer({ min: 1930, max: 2005 }),
      heightMm: fc.integer({ min: 240, max: 460 }).map((x) => x * 5),
      dailyActivity: fc.constantFrom('seated', 'mixed', 'onFeet' as const),
      trainingDaysPerWeek: fc.constant(0),
      trainingDay: fc.constant([]),
    }),
    update: fc.integer({ min: 240, max: 460 }).map((x) => ({ heightMm: x * 5 })),
    maxPerScope: 1,
  },
  // 028: one food-prefs document per person; `doc` is the synthetic default document.
  food_prefs: {
    insert: fc.record({
      doc: fc.constant({
        v: 1,
        sensitivities: [],
        excludedFoodIds: [],
        smallOkWeeklyCap: null,
        avoidTags: [],
        personalSlots: null,
        taste: {},
        onboarding: { status: 'new', done: [] },
      }),
      rev: fc.nat({ max: 1000 }),
    }),
    update: fc.nat({ max: 1000 }).map((rev) => ({ rev })),
    maxPerScope: 1,
  },
  // 025d: one plan-fit document per person; `doc` is the synthetic empty document.
  plan_fit: {
    insert: fc.record({
      doc: fc.constant({ v: 1, timeline: [], prefs: { enabled: true, ack: null } }),
      rev: fc.nat({ max: 1000 }),
    }),
    update: fc.nat({ max: 1000 }).map((rev) => ({ rev })),
    maxPerScope: 1,
  },
  // 033: one week per household and Monday; the update leaves the unique columns alone.
  week_plan: {
    insert: fc.record({
      start: fc.constantFrom('2026-03-02'),
      doc: fc.constant({ v: 1 }),
      rev: fc.nat({ max: 1000 }),
    }),
    update: fc.nat({ max: 1000 }).map((rev) => ({ rev })),
    maxPerScope: 1,
  },
  // 042b: one list per household and Monday; the update leaves the unique columns alone.
  shopping_list: {
    insert: fc.record({
      start: fc.constantFrom('2026-03-02'),
      rev: fc.nat({ max: 1000 }),
      sourceStamp: fc.constant('stamp'),
    }),
    update: fc.nat({ max: 1000 }).map((rev) => ({ rev })),
    maxPerScope: 1,
  },
  // 042b: manual items (no list), so no parent; the flags are registers the update may flip.
  shopping_item: {
    insert: fc.record({
      itemKey: fc.constant('food:arroz-cru'),
      name: fc.constant('Arroz'),
      aisle: fc.constant('dryGoods'),
      unit: fc.constant('g'),
    }),
    update: fc.boolean().map((checked) => ({ checked })),
    maxPerScope: null,
  },
  // 060b: one store per household and name; the update leaves the unique columns alone.
  store: {
    insert: fc.record({ name: fc.constant('Loja P7'), nameKey: fc.constant('loja p7') }),
    update: fc.constantFrom(new Date('2026-03-02T00:00:00Z'), null).map((archivedAt) => ({
      archivedAt,
    })),
    maxPerScope: 1,
  },
  // 060b: the parent store is the owner's household's (composite FK).
  store_product: {
    insert: fc.record({
      storeId: fc.constant('00000000-0000-4000-8000-000000000000'),
      itemKey: fc.constant('food:arroz-cru'),
      unit: fc.constant('g'),
      packSize: fc.constant(1000),
    }),
    update: fc.boolean().map((loose) => ({ loose })),
    maxPerScope: 1,
    parentFor: async (t, owner) => ({ storeId: await storeParent(t, owner) }),
  },
  // 060b: the parent store product is the owner's household's.
  price_point: {
    insert: fc.record({
      storeProductId: fc.constant('00000000-0000-4000-8000-000000000000'),
      priceCents: fc.integer({ min: 1, max: 100_000 }),
      observedOn: fc.constantFrom('2026-03-01', '2026-03-02'),
      source: fc.constantFrom('manual', 'receipt' as const),
      confidence: fc.constantFrom('high', 'medium' as const),
    }),
    update: fc.integer({ min: 1, max: 100_000 }).map((priceCents) => ({ priceCents })),
    maxPerScope: null,
    parentFor: async (t, owner) => {
      const storeId = await storeParent(t, owner);
      const [row] = await t.query<{ id: string }>(
        `insert into store_product (household_id, store_id, item_key, unit, pack_size)
         values ('${owner}', '${storeId}', 'food:arroz-cru', 'g', 1000)
         on conflict (store_id, item_key, unit, pack_size, loose)
         do update set loose = store_product.loose returning id`,
      );
      if (!row) throw new Error('no parent row');
      return { storeProductId: row.id };
    },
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
