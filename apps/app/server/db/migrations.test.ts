import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { DEFAULT_SHARING } from '@prato/domain';
import { describe, expect, it } from 'vitest';
import * as schema from './schema.ts';
import { TABLE_SCOPE } from './scope.ts';
import { sharingFromRow } from './scoped.ts';
import { seedHouseholds } from './test/fixtures.ts';
import { createTestDb, migrationsFolder } from './test/pglite.ts';

interface Journal {
  entries: { idx: number; when: number; tag: string }[];
}

const journal = JSON.parse(
  readFileSync(`${migrationsFolder}/meta/_journal.json`, 'utf8'),
) as Journal;

const applied = 'select count(*)::int as n from drizzle.__drizzle_migrations';

/** Synthetic H1 (A, B with profiles) and H2 (C), using only the columns of the first migration. */
const SEED_CORE_SQL = `
  insert into household (id, name) values
    ('00000000-0000-4000-8000-0000000000a1', 'Casa 1'),
    ('00000000-0000-4000-8000-0000000000a2', 'Casa 2');
  insert into person (id, household_id, role, display_name) values
    ('00000000-0000-4000-8000-0000000000b1', '00000000-0000-4000-8000-0000000000a1', 'owner', 'Pessoa A'),
    ('00000000-0000-4000-8000-0000000000b2', '00000000-0000-4000-8000-0000000000a1', 'partner', 'Pessoa B'),
    ('00000000-0000-4000-8000-0000000000b3', '00000000-0000-4000-8000-0000000000a2', 'owner', 'Pessoa C');
  insert into nutrition_profile (person_id) values
    ('00000000-0000-4000-8000-0000000000b1'),
    ('00000000-0000-4000-8000-0000000000b2');
`;

async function publicTables(pg: PGlite): Promise<string[]> {
  const r = await pg.query<{ table_name: string }>(
    `select table_name from information_schema.tables
     where table_schema = 'public' and table_type = 'BASE TABLE' order by table_name`,
  );
  return r.rows.map((x) => x.table_name);
}

async function publicColumns(pg: PGlite): Promise<string[]> {
  const r = await pg.query<{ c: string }>(
    `select table_name || '.' || column_name as c from information_schema.columns
     where table_schema = 'public' order by 1`,
  );
  return r.rows.map((x) => x.c);
}

async function rowCounts(pg: PGlite): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const t of await publicTables(pg)) {
    const r = await pg.query<{ n: number }>(`select count(*)::int as n from "${t}"`);
    out[t] = r.rows[0]?.n ?? -1;
  }
  return out;
}

describe('migrations (AC3)', () => {
  it('createTestDb applies every migration on a fresh in-memory database', async () => {
    const t = await createTestDb();
    try {
      const [r] = await t.query<{ n: number }>(applied);
      expect(r?.n).toBe(journal.entries.length);
      await expect(seedHouseholds(t.db)).resolves.toBeDefined();
    } finally {
      await t.close();
    }
  });

  it('re-applying the migrations is a no-op', async () => {
    const t = await createTestDb();
    try {
      await seedHouseholds(t.db);
      await expect(t.migrate()).resolves.toBeUndefined();
      const [r] = await t.query<{ n: number }>(applied);
      expect(r?.n).toBe(journal.entries.length);
      const people = await t.db.select().from(schema.person);
      expect(people).toHaveLength(3);
    } finally {
      await t.close();
    }
  });

  it('every step of the upgrade path keeps existing columns and rows', async () => {
    const pg = new PGlite();
    const db = drizzle({ client: pg, schema });
    const core = ['household', 'nutrition_profile', 'person'];
    let seeded = false;
    try {
      const ordered = [...journal.entries].sort((a, b) => a.idx - b.idx);
      for (const entry of ordered) {
        const columnsBefore = await publicColumns(pg);
        const countsBefore = await rowCounts(pg);
        const file = readFileSync(`${migrationsFolder}/${entry.tag}.sql`, 'utf8');
        for (const stmt of file.split('--> statement-breakpoint')) {
          if (stmt.trim()) await pg.exec(stmt);
        }
        const columnsAfter = await publicColumns(pg);
        expect(columnsAfter).toEqual(expect.arrayContaining(columnsBefore));
        const countsAfter = await rowCounts(pg);
        for (const [table, n] of Object.entries(countsBefore)) {
          expect({ table, n: countsAfter[table] }).toEqual({ table, n });
        }
        // Seed once the core tables exist, so later steps run against populated tables. Raw SQL
        // with only the 0000 columns: the drizzle schema names columns later steps add.
        if (!seeded && core.every((c) => columnsAfter.some((x) => x.startsWith(`${c}.`)))) {
          await pg.exec(SEED_CORE_SQL);
          seeded = true;
        }
      }
      expect(seeded).toBe(true);
      expect(await publicTables(pg)).toEqual(Object.keys(TABLE_SCOPE).sort());
      // 011a: pre-existing persons stay unlinked, and the drizzle schema reads them.
      const people = await db.select().from(schema.person);
      expect(people).toHaveLength(3);
      expect(people.every((p) => p.userId === null)).toBe(true);
      // 032b: persons created before `eats_leftovers` read `true`.
      for (const p of people) expect(p.eatsLeftovers).toBe(true);
      // 031b: persons created before `portion_scale` read the default portion.
      for (const p of people) expect(p.portionScale).toBe(1);
      // 012b: persons created before `sharing_prefs` read the defaults.
      for (const p of people) expect(sharingFromRow(p)).toEqual(DEFAULT_SHARING);
      // An unknown measurement level (set by raw SQL; there is no CHECK) reads as 'off'.
      await pg.exec(`update person set share_measurements = 'Full; drop' where role = 'owner'`);
      const garbled = await db.select().from(schema.person);
      for (const p of garbled) expect(sharingFromRow(p).measurements).toBe('off');
    } finally {
      await pg.close();
    }
  });

  it('0015_measurements is create-only: two person tables and their foreign keys (025b1)', () => {
    const entry = journal.entries.find((e) => e.tag.endsWith('_measurements'));
    if (!entry) throw new Error('measurements migration missing');
    const file = readFileSync(`${migrationsFolder}/${entry.tag}.sql`, 'utf8');
    const stmts = file
      .split('--> statement-breakpoint')
      .map((x) => x.trim())
      .filter(Boolean);
    expect(stmts.map((x) => x.split(/\s+/).slice(0, 3).join(' '))).toEqual([
      'CREATE TABLE "body_measurement"',
      'CREATE TABLE "estimate_profile"',
      'ALTER TABLE "body_measurement"',
      'ALTER TABLE "estimate_profile"',
    ]);
    expect(file.replace(/ON (DELETE|UPDATE) [a-z ]+/g, '')).not.toMatch(
      /\b(DROP|RENAME|UPDATE|DELETE)\b/i,
    );
  });

  it('0018_stores_prices is create-only: three household tables, composite keys and one index (060b)', () => {
    const entry = journal.entries.find((e) => e.tag.endsWith('_stores_prices'));
    if (!entry) throw new Error('stores_prices migration missing');
    const file = readFileSync(`${migrationsFolder}/${entry.tag}.sql`, 'utf8');
    const stmts = file
      .split('--> statement-breakpoint')
      .map((x) => x.trim())
      .filter(Boolean);
    const kinds = stmts.map((x) => x.split(/\s+/).slice(0, 3).join(' '));
    expect(kinds.filter((k) => k.startsWith('CREATE TABLE')).sort()).toEqual([
      'CREATE TABLE "price_point"',
      'CREATE TABLE "store"',
      'CREATE TABLE "store_product"',
    ]);
    expect(kinds.every((k) => /^(CREATE TABLE|ALTER TABLE|CREATE INDEX)/.test(k))).toBe(true);
    expect(file.replace(/ON (DELETE|UPDATE) [a-z ]+/g, '')).not.toMatch(
      /\b(DROP|RENAME|UPDATE|DELETE)\b/i,
    );
  });

  it('0019_food_prefs is create-only: one person table and its foreign key (028b)', () => {
    const entry = journal.entries.find((e) => e.tag.endsWith('_food_prefs'));
    if (!entry) throw new Error('food_prefs migration missing');
    const file = readFileSync(`${migrationsFolder}/${entry.tag}.sql`, 'utf8');
    const stmts = file
      .split('--> statement-breakpoint')
      .map((x) => x.trim())
      .filter(Boolean);
    expect(stmts.map((x) => x.split(/\s+/).slice(0, 3).join(' '))).toEqual([
      'CREATE TABLE "food_prefs"',
      'ALTER TABLE "food_prefs"',
    ]);
    expect(file.replace(/ON (DELETE|UPDATE) [a-z ]+/g, '')).not.toMatch(
      /\b(DROP|RENAME|UPDATE|DELETE)\b/i,
    );
  });

  it('0017_plan_fit is create-only: one person table and its foreign key (025d)', () => {
    const entry = journal.entries.find((e) => e.tag.endsWith('_plan_fit'));
    if (!entry) throw new Error('plan_fit migration missing');
    const file = readFileSync(`${migrationsFolder}/${entry.tag}.sql`, 'utf8');
    const stmts = file
      .split('--> statement-breakpoint')
      .map((x) => x.trim())
      .filter(Boolean);
    expect(stmts.map((x) => x.split(/\s+/).slice(0, 3).join(' '))).toEqual([
      'CREATE TABLE "plan_fit"',
      'ALTER TABLE "plan_fit"',
    ]);
    expect(file.replace(/ON (DELETE|UPDATE) [a-z ]+/g, '')).not.toMatch(
      /\b(DROP|RENAME|UPDATE|DELETE)\b/i,
    );
  });

  it('0016_shopping is create-only: two household tables, their keys and one partial index (042b)', () => {
    const entry = journal.entries.find((e) => e.tag.endsWith('_shopping'));
    if (!entry) throw new Error('shopping migration missing');
    const file = readFileSync(`${migrationsFolder}/${entry.tag}.sql`, 'utf8');
    const stmts = file
      .split('--> statement-breakpoint')
      .map((x) => x.trim())
      .filter(Boolean);
    expect(stmts.map((x) => x.split(/\s+/).slice(0, 3).join(' '))).toEqual([
      'CREATE TABLE "shopping_item"',
      'CREATE TABLE "shopping_list"',
      'ALTER TABLE "shopping_item"',
      'ALTER TABLE "shopping_item"',
      'ALTER TABLE "shopping_list"',
      'CREATE UNIQUE INDEX',
    ]);
    expect(file.replace(/ON (DELETE|UPDATE) [a-z ]+/g, '')).not.toMatch(
      /\b(DROP|RENAME|UPDATE|DELETE)\b/i,
    );
  });

  it('0013_household_product is create-only: one household table and its foreign key (041c)', () => {
    const entry = journal.entries.find((e) => e.tag.endsWith('_household_product'));
    if (!entry) throw new Error('household_product migration missing');
    const file = readFileSync(`${migrationsFolder}/${entry.tag}.sql`, 'utf8');
    const stmts = file
      .split('--> statement-breakpoint')
      .map((x) => x.trim())
      .filter(Boolean);
    expect(stmts.map((x) => x.split(/\s+/).slice(0, 3).join(' '))).toEqual([
      'CREATE TABLE "household_product"',
      'ALTER TABLE "household_product"',
    ]);
    expect(file.replace(/ON (DELETE|UPDATE) [a-z ]+/g, '')).not.toMatch(
      /\b(DROP|RENAME|UPDATE|DELETE)\b/i,
    );
  });

  it('0012_week_plan is create-only: a household and a person week table (033b)', () => {
    const entry = journal.entries.find((e) => e.tag.endsWith('_week_plan'));
    if (!entry) throw new Error('week_plan migration missing');
    const file = readFileSync(`${migrationsFolder}/${entry.tag}.sql`, 'utf8');
    const stmts = file
      .split('--> statement-breakpoint')
      .map((x) => x.trim())
      .filter(Boolean);
    expect(stmts.map((x) => x.split(/\s+/).slice(0, 3).join(' '))).toEqual([
      'CREATE TABLE "week_plan"',
      'CREATE TABLE "week_plan_person"',
      'ALTER TABLE "week_plan"',
      'ALTER TABLE "week_plan_person"',
      'ALTER TABLE "week_plan_person"',
    ]);
    expect(file.replace(/ON (DELETE|UPDATE) [a-z ]+/g, '')).not.toMatch(
      /\b(DROP|RENAME|UPDATE|DELETE)\b/i,
    );
  });

  it('0011_supplements is create-only: two new person tables and their constraints (025f)', () => {
    const entry = journal.entries.find((e) => e.tag.endsWith('_supplements'));
    if (!entry) throw new Error('supplements migration missing');
    const file = readFileSync(`${migrationsFolder}/${entry.tag}.sql`, 'utf8');
    const stmts = file
      .split('--> statement-breakpoint')
      .map((x) => x.trim())
      .filter(Boolean);
    expect(stmts.map((x) => x.split(/\s+/).slice(0, 3).join(' '))).toEqual([
      'CREATE TABLE "supplement"',
      'CREATE TABLE "supplement_log"',
      'ALTER TABLE "supplement"',
      'ALTER TABLE "supplement_log"',
      'ALTER TABLE "supplement_log"',
      'CREATE UNIQUE INDEX',
    ]);
    expect(file.replace(/ON (DELETE|UPDATE) [a-z ]+/g, '')).not.toMatch(
      /\b(DROP|RENAME|UPDATE|DELETE)\b/i,
    );
  });

  it('0014_eats_leftovers adds exactly one column to person (032b AC6)', () => {
    const entry = journal.entries.find((e) => e.tag.endsWith('_eats_leftovers'));
    if (!entry) throw new Error('eats_leftovers migration missing');
    const file = readFileSync(`${migrationsFolder}/${entry.tag}.sql`, 'utf8');
    const stmts = file
      .split('--> statement-breakpoint')
      .map((x) => x.trim().replace(/;$/, ''))
      .filter(Boolean);
    expect(stmts).toEqual([
      'ALTER TABLE "person" ADD COLUMN "eats_leftovers" boolean DEFAULT true NOT NULL',
    ]);
  });

  it('0010_portion_scale adds exactly one column to person (031b AC1)', () => {
    const entry = journal.entries.find((e) => e.tag.endsWith('_portion_scale'));
    if (!entry) throw new Error('portion_scale migration missing');
    const file = readFileSync(`${migrationsFolder}/${entry.tag}.sql`, 'utf8');
    const stmts = file
      .split('--> statement-breakpoint')
      .map((x) => x.trim().replace(/;$/, ''))
      .filter(Boolean);
    expect(stmts).toEqual([
      'ALTER TABLE "person" ADD COLUMN "portion_scale" double precision DEFAULT 1 NOT NULL',
    ]);
  });

  it('0005_sharing_prefs adds the eight sharing columns to person and nothing else (012b AC5)', () => {
    const entry = journal.entries.find((e) => e.tag.endsWith('_sharing_prefs'));
    if (!entry) throw new Error('sharing_prefs migration missing');
    const file = readFileSync(`${migrationsFolder}/${entry.tag}.sql`, 'utf8');
    const stmts = file
      .split('--> statement-breakpoint')
      .map((x) => x.trim().replace(/;$/, ''))
      .filter(Boolean);
    expect(stmts).toEqual([
      'ALTER TABLE "person" ADD COLUMN "share_personal_meals" boolean DEFAULT true NOT NULL',
      'ALTER TABLE "person" ADD COLUMN "share_portions" boolean DEFAULT true NOT NULL',
      'ALTER TABLE "person" ADD COLUMN "share_plan" boolean DEFAULT false NOT NULL',
      'ALTER TABLE "person" ADD COLUMN "share_goals" boolean DEFAULT false NOT NULL',
      'ALTER TABLE "person" ADD COLUMN "share_logs" boolean DEFAULT false NOT NULL',
      'ALTER TABLE "person" ADD COLUMN "share_supplements" boolean DEFAULT false NOT NULL',
      'ALTER TABLE "person" ADD COLUMN "share_training" boolean DEFAULT false NOT NULL',
      `ALTER TABLE "person" ADD COLUMN "share_measurements" text DEFAULT 'off' NOT NULL`,
    ]);
  });
});
