/**
 * `GET /api/oauth/consent-info?<signed query>` (spec 013a), behind `requireSession`: what the
 * consent screen may show about a pending authorization. The signed query is verified before
 * anything is read; a bad or expired one is 400 `OAUTH_REQUEST_INVALID`. No user data.
 */
import { Hono } from 'hono';
import type { ConsentInfo } from '../auth/consent-info.ts';
import type { SessionEnv } from '../http/session.ts';

export interface OAuthDeps {
  /** Bound to the Better Auth secret and the client store; null when auth is unconfigured. */
  consentInfo: ((query: string) => Promise<ConsentInfo | null>) | null;
}

export function oauthRoutes({ consentInfo }: OAuthDeps) {
  const app = new Hono<SessionEnv>();
  app.get('/consent-info', async (c) => {
    c.header('cache-control', 'no-store');
    if (!consentInfo) return c.json({ error: 'auth_unconfigured' }, 503);
    const info = await consentInfo(new URL(c.req.url).search.slice(1));
    if (!info) return c.json({ code: 'OAUTH_REQUEST_INVALID' }, 400);
    return c.json(info, 200);
  });
  return app;
}
