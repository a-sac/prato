import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { describe, expect, it } from 'vitest';
import * as schema from './schema.ts';
import { TABLE_SCOPE } from './scope.ts';
import { seedHouseholds } from './test/fixtures.ts';
import { createTestDb, migrationsFolder } from './test/pglite.ts';

interface Journal {
  entries: { idx: number; when: number; tag: string }[];
}

const journal = JSON.parse(
  readFileSync(`${migrationsFolder}/meta/_journal.json`, 'utf8'),
) as Journal;

const applied = 'select count(*)::int as n from drizzle.__drizzle_migrations';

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
        // Seed once the core tables exist, so later steps run against populated tables.
        if (!seeded && core.every((c) => columnsAfter.some((x) => x.startsWith(`${c}.`)))) {
          await seedHouseholds(db);
          seeded = true;
        }
      }
      expect(seeded).toBe(true);
      expect(await publicTables(pg)).toEqual(Object.keys(TABLE_SCOPE).sort());
    } finally {
      await pg.close();
    }
  });
});
