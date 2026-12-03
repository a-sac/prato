import { describe, expect, it } from 'vitest';
import { devServerExclude, WELL_KNOWN_OAUTH_ROUTE } from './routes.ts';

describe('devServerExclude (013 AC4, 013b)', () => {
  const exclude = devServerExclude();
  const forwarded = (url: string) => !exclude.test(url);

  it('forwards /api and the OAuth discovery paths to the API, as on Vercel', () => {
    for (const url of [
      '/api',
      '/api/health',
      '/api/auth/oauth2/authorize?client_id=x&state=y',
      '/.well-known/oauth-authorization-server/api/auth',
      '/.well-known/oauth-protected-resource',
      '/.well-known/oauth-protected-resource/mcp',
      '/.well-known/openid-configuration',
      '/.well-known/oauth-protected-resource?x=1',
      '/mcp',
      '/mcp?x=1',
    ]) {
      expect(forwarded(url), url).toBe(true);
      // Same decision as the Vercel route, query aside.
      if (url.startsWith('/.well-known/')) {
        expect(new RegExp(WELL_KNOWN_OAUTH_ROUTE).test(url.split('?')[0] ?? ''), url).toBe(true);
      }
    }
  });

  it('keeps everything else with Vite', () => {
    for (const url of [
      '/',
      '/entrar',
      '/autorizar?x=1',
      '/apix',
      '/src/main.tsx',
      '/.well-known/assetlinks.json',
      '/.well-known/oauth-authorization-serverx',
      '/x/api/health',
      '/mcpx',
      '/mcp/x',
    ]) {
      expect(forwarded(url), url).toBe(false);
    }
  });
});
