/**
 * Build-time migration step (spec 010a, ADR-023/024): the last command of the Vercel build.
 * Decides first (pure, no driver loaded); only a guarded `run` imports `pg`, opens one direct
 * `Client` and applies the committed migrations under an advisory lock. Prints codes only: never
 * SQL, the URL, the host or its hash.
 *
 * CLI: `node scripts/db-migrate.ts` (run from apps/app). Skips everywhere except Vercel builds of
 * `main` (production) and `develop` (preview).
 */
import { fileURLToPath } from 'node:url';
import {
  decideMigrate,
  guardedMigrate,
  type MigrateConn,
  type MigrateEnv,
} from '../server/db/migrate-guard.ts';

export interface MigrateSession extends MigrateConn {
  end: () => Promise<void>;
}

export interface MigrateDeps {
  connect: (url: string) => Promise<MigrateSession>;
  log: (line: string) => void;
}

const migrationsFolder = fileURLToPath(new URL('../server/db/migrations', import.meta.url));

/** One direct `pg` Client; ends it itself if connecting fails. */
async function connectPg(url: string): Promise<MigrateSession> {
  const { default: pg } = await import('pg');
  const { drizzle } = await import('drizzle-orm/node-postgres');
  const { migrate } = await import('drizzle-orm/node-postgres/migrator');
  const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 30_000 });
  client.on('error', () => undefined);
  try {
    await client.connect();
  } catch (err) {
    await client.end().catch(() => undefined);
    throw err;
  }
  const db = drizzle({ client });
  return {
    query: async <T>(text: string, params?: unknown[]) =>
      (await client.query(text, params)).rows as T[],
    migrate: () => migrate(db, { migrationsFolder }),
    end: () => client.end(),
  };
}

export const defaultDeps: MigrateDeps = {
  connect: connectPg,
  log: (line) => {
    console.log(line);
  },
};

export async function main(env: MigrateEnv, deps: MigrateDeps): Promise<number> {
  const decision = decideMigrate(env);
  if (decision.kind === 'skip') {
    deps.log('db:migrate skip');
    return 0;
  }
  if (decision.kind === 'fail') {
    deps.log(`db:migrate fail ${decision.code}`);
    return 1;
  }
  let session: MigrateSession;
  try {
    session = await deps.connect(decision.url);
  } catch {
    deps.log('db:migrate fail connectFailed');
    return 1;
  }
  try {
    const result = await guardedMigrate(session, {
      target: decision.target,
      hostSha256: decision.hostSha256,
    });
    if (result.code !== 'ok') {
      deps.log(`db:migrate fail ${result.code}`);
      return 1;
    }
    deps.log(`db:migrate ok ${decision.target} applied=${String(result.applied)}`);
    return 0;
  } finally {
    await session.end().catch(() => undefined);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.env, defaultDeps);
}
