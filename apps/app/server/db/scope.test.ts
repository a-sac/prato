import { readFileSync } from 'node:fs';
import { is } from 'drizzle-orm';
import { getTableConfig, PgTable, type PgColumn } from 'drizzle-orm/pg-core';
import { describe, expect, expectTypeOf, it } from 'vitest';
import * as schema from './schema.ts';
import {
  PERSON_TABLES,
  type PersonTableName,
  type ScopedTableName,
  SHARED_EXCLUDED,
  SHARED_TABLES,
  type SharedTableName,
  SYSTEM_TABLES,
  SYSTEM_TABLES_WITH_OPTIONAL_USER,
  TABLE_SCOPE,
  type TableName,
} from './scope.ts';

const exported = Object.values(schema);
const tables = exported.map((t) => getTableConfig(t));

function column(cfg: ReturnType<typeof getTableConfig>, name: string): PgColumn | undefined {
  return cfg.columns.find((c) => c.name === name);
}

function fkTo(cfg: ReturnType<typeof getTableConfig>, col: string, target: string) {
  return cfg.foreignKeys.find((fk) => {
    const ref = fk.reference();
    return (
      ref.columns.length === 1 &&
      ref.columns[0]?.name === col &&
      getTableConfig(ref.foreignTable).name === target &&
      ref.foreignColumns[0]?.name === 'id'
    );
  });
}

describe('TABLE_SCOPE registry', () => {
  it('classifies every exported table and nothing else', () => {
    expect(exported.every((v) => is(v, PgTable))).toBe(true);
    expect(Object.keys(TABLE_SCOPE).sort()).toEqual(tables.map((t) => t.name).sort());
  });

  it('has the expected core classification', () => {
    expect(TABLE_SCOPE).toEqual({
      household: 'root',
      person: 'household',
      household_invite: 'household',
      recipe: 'household',
      household_product: 'household',
      shopping_list: 'household',
      shopping_item: 'household',
      store: 'household',
      store_product: 'household',
      price_point: 'household',
      nutrition_profile: 'person',
      household_context: 'household',
      person_context: 'person',
      plan_rules_version: 'person',
      supplement: 'person',
      supplement_log: 'person',
      week_plan: 'household',
      week_plan_person: 'person',
      body_measurement: 'person',
      estimate_profile: 'person',
      plan_fit: 'person',
      food_prefs: 'person',
      deploy_target: 'system',
      auth_user: 'system',
      auth_session: 'user',
      auth_account: 'user',
      auth_verification: 'system',
      auth_rate_limit: 'system',
      auth_jwks: 'system',
      oauth_client: 'system',
      oauth_resource: 'system',
      oauth_client_resource: 'system',
      oauth_client_assertion: 'system',
      oauth_access_token: 'system',
      oauth_consent: 'user',
      oauth_refresh_token: 'user',
    });
  });

  it('the only root table is household', () => {
    expect(Object.entries(TABLE_SCOPE).filter(([, s]) => s === 'root')).toEqual([
      ['household', 'root'],
    ]);
  });

  it.each(tables.filter((t) => TABLE_SCOPE[t.name as keyof typeof TABLE_SCOPE] === 'person'))(
    'person-scoped $name has person_id uuid NOT NULL → person.id ON DELETE CASCADE',
    (cfg) => {
      const col = column(cfg, 'person_id');
      expect(col?.getSQLType()).toBe('uuid');
      expect(col?.notNull).toBe(true);
      expect(fkTo(cfg, 'person_id', 'person')?.onDelete).toBe('cascade');
    },
  );

  it.each(tables.filter((t) => TABLE_SCOPE[t.name as keyof typeof TABLE_SCOPE] === 'household'))(
    'household-scoped $name has household_id uuid NOT NULL → household.id',
    (cfg) => {
      const col = column(cfg, 'household_id');
      expect(col?.getSQLType()).toBe('uuid');
      expect(col?.notNull).toBe(true);
      expect(fkTo(cfg, 'household_id', 'household')).toBeDefined();
    },
  );

  it.each(tables.filter((t) => TABLE_SCOPE[t.name as keyof typeof TABLE_SCOPE] === 'user'))(
    'user-scoped $name has user_id uuid NOT NULL → auth_user.id ON DELETE CASCADE',
    (cfg) => {
      const col = column(cfg, 'user_id');
      expect(col?.getSQLType()).toBe('uuid');
      expect(col?.notNull).toBe(true);
      expect(fkTo(cfg, 'user_id', 'auth_user')?.onDelete).toBe('cascade');
    },
  );

  it('user scope covers exactly the auth session, account, OAuth consent and refresh tables', () => {
    expect(
      Object.entries(TABLE_SCOPE)
        .filter(([, s]) => s === 'user')
        .map(([t]) => t)
        .sort(),
    ).toEqual(['auth_account', 'auth_session', 'oauth_consent', 'oauth_refresh_token']);
  });

  it('system tables carry neither scope column and are allowlisted', () => {
    const system = tables.filter(
      (t) => TABLE_SCOPE[t.name as keyof typeof TABLE_SCOPE] === 'system',
    );
    expect(system.map((t) => t.name).sort()).toEqual([...SYSTEM_TABLES].sort());
    for (const cfg of system) {
      expect(column(cfg, 'person_id')).toBeUndefined();
      expect(column(cfg, 'household_id')).toBeUndefined();
      const userId = column(cfg, 'user_id');
      if (SYSTEM_TABLES_WITH_OPTIONAL_USER.includes(cfg.name as TableName)) {
        expect(userId?.notNull).toBe(false);
      } else {
        expect(userId).toBeUndefined();
      }
    }
  });
});

describe('scoped table lists (012 AC6)', () => {
  const entries = Object.entries(TABLE_SCOPE);

  it('PERSON_TABLES is every person entry', () => {
    expect([...PERSON_TABLES].sort()).toEqual(
      entries
        .filter(([, s]) => s === 'person')
        .map(([t]) => t)
        .sort(),
    );
  });

  it('SHARED_TABLES is every household entry minus SHARED_EXCLUDED', () => {
    const household = entries.filter(([, s]) => s === 'household').map(([t]) => t);
    expect([...SHARED_TABLES].sort()).toEqual(
      household.filter((t) => !(SHARED_EXCLUDED as readonly string[]).includes(t)).sort(),
    );
    for (const t of SHARED_EXCLUDED) expect(TABLE_SCOPE[t]).toBe('household');
  });

  it('029b context tables are scoped and not excluded', () => {
    expect(SHARED_TABLES).toContain('household_context');
    expect(PERSON_TABLES).toContain('person_context');
    expect(SHARED_EXCLUDED as readonly string[]).not.toContain('household_context');
  });

  it('person is excluded from shared access', () => {
    expect(SHARED_EXCLUDED).toContain('person');
    expect(SHARED_TABLES).not.toContain('person');
  });

  it('household_invite is household-scoped but excluded from shared access, with a reason', () => {
    expect(TABLE_SCOPE.household_invite).toBe('household');
    expect(SHARED_EXCLUDED).toContain('household_invite');
    expect(SHARED_TABLES).not.toContain('household_invite');
    const source = readFileSync(new URL('./scope.ts', import.meta.url), 'utf8');
    expect(source).toMatch(
      /'household_invite', \/\/ holds secret hashes and an email; only server\/db\/invites\.ts/,
    );
    expectTypeOf<'household_invite'>().not.toExtend<SharedTableName>();
    expectTypeOf<'household_invite'>().not.toExtend<ScopedTableName>();
  });

  it('derives literal unions from the registry', () => {
    expectTypeOf<PersonTableName>().toEqualTypeOf<
      | 'nutrition_profile'
      | 'person_context'
      | 'plan_rules_version'
      | 'supplement'
      | 'supplement_log'
      | 'week_plan_person'
      | 'body_measurement'
      | 'estimate_profile'
      | 'plan_fit'
      | 'food_prefs'
    >();
    expectTypeOf<SharedTableName>().toEqualTypeOf<
      | 'recipe'
      | 'household_context'
      | 'week_plan'
      | 'household_product'
      | 'shopping_list'
      | 'shopping_item'
      | 'store'
      | 'store_product'
      | 'price_point'
    >();
    expectTypeOf<ScopedTableName>().toEqualTypeOf<PersonTableName | SharedTableName>();
    expectTypeOf(TABLE_SCOPE.household).toEqualTypeOf<'root'>();
  });
});
