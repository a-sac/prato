/**
 * Better Auth browser client (011's package; no new dependency). 013a appends
 * `oauthProviderClient()`. Its nanostore `useSession` is never used: TanStack Query's `me` entry is
 * the only session cache, and nothing subscribes to the session atom, so it never fetches
 * `get-session`.
 */
import { createAuthClient } from 'better-auth/client';

export const authClient = createAuthClient({ basePath: '/api/auth', plugins: [] });
