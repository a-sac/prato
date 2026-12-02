import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import * as schema from '../schema.ts';
import type { Db } from '../types.ts';

export const migrationsFolder = fileURLToPath(new URL('../migrations', import.meta.url));

export interface TestDb {
  db: Db;
  close: () => Promise<void>;
  /** Re-runs the drizzle migrator on this database (a no-op once applied). */
  migrate: () => Promise<void>;
  /** Raw SQL for catalog assertions (information_schema, drizzle's journal table). */
  query: <T>(sql: string) => Promise<T[]>;
}

// Booting PGlite costs ~2-3 s; cloning a migrated template costs ~0.4 s. One template per worker
// and migrations folder.
const templates = new Map<string, Promise<PGlite>>();

async function migratedTemplate(folder: string): Promise<PGlite> {
  const client = new PGlite();
  await migrate(drizzle({ client, schema }), { migrationsFolder: folder });
  return client;
}

export interface TestDbOptions {
  /** Absolute path of the migrations; a bundle must pass it because `import.meta.url` moves. */
  migrationsFolder?: string;
  /** Spy on every SQL statement drizzle sends (013 AC3: discovery makes zero DB queries). */
  onQuery?: (sql: string) => void;
}

/** A fresh in-memory Postgres with every committed migration applied by the drizzle migrator. */
export async function createTestDb(opts: TestDbOptions = {}): Promise<TestDb> {
  const folder = opts.migrationsFolder ?? migrationsFolder;
  let template = templates.get(folder);
  if (!template) {
    template = migratedTemplate(folder);
    templates.set(folder, template);
  }
  const client = (await (await template).clone()) as PGlite;
  const onQuery = opts.onQuery;
  const db = drizzle({
    client,
    schema,
    ...(onQuery
      ? {
          logger: {
            logQuery: (sql: string) => {
              onQuery(sql);
            },
          },
        }
      : {}),
  });
  return {
    db,
    close: () => client.close(),
    migrate: () => migrate(db, { migrationsFolder: folder }),
    query: async <T>(sql: string) => (await client.query<T>(sql)).rows,
  };
}
