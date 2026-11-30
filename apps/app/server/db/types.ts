import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import type * as schema from './schema.ts';

/** Driver-agnostic database handle, shared by pglite (tests) and Neon (010a). */
export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;
