/**
 * OAuth client bookkeeping (spec 013). Trusted zone: reads `oauth_client` only to count DCR
 * clients for the registration cap. CIMD clients (whose `client_id` is their metadata URL) do
 * not count. Reads no user data and logs nothing.
 */
import { count, notLike } from 'drizzle-orm';
import { oauth_client } from './schema.ts';
import type { Db } from './types.ts';

export async function countDcrClients(db: Db): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(oauth_client)
    .where(notLike(oauth_client.clientId, 'https://%'));
  return row?.n ?? 0;
}
