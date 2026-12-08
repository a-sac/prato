import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build, type Plugin } from 'esbuild';
import { SYNTHETIC_MARKER } from '../e2e/users.ts';
import { INSA_OUT, decideInsaBuild } from './foods/insa-build.ts';
import { API_ROUTE, MCP_ROUTE, WELL_KNOWN_OAUTH_ROUTE } from './routes.ts';

export interface Route {
  src?: string;
  dest?: string;
  handle?: string;
  headers?: Record<string, string>;
  continue?: boolean;
}

/**
 * The two constant `<style>` elements React Aria (react-aria 3.54.0, pinned via
 * react-aria-components 1.23.0) prepends to `document.head` at runtime: the press `touch-action`
 * rule (any React Aria Button) and the iOS WebKit scroll lock behind a modal. Allowed by hash so
 * `style-src` stays strict: no 'unsafe-inline', no static nonce (ADR-063, 012e notes).
 * `vercel-output.test.ts` recomputes both from the installed package and fails on drift.
 */
export const REACT_ARIA_STYLE_HASHES = {
  press: "'sha256-38RhXrc7EdReTKsOm23ZPOCUgniTUUcjky8QOOrQx6o='",
  preventScroll: "'sha256-gYiS/BvZvRcK27JIXTuwhZ3hs2+VJ1X+2gUlE+farlg='",
} as const;

/** CSP directives. Extend here (MCP/OAuth in 013). */
export const cspDirectives: Record<string, string[]> = {
  'default-src': ["'self'"],
  'script-src': ["'self'"],
  'style-src': ["'self'", REACT_ARIA_STYLE_HASHES.press, REACT_ARIA_STYLE_HASHES.preventScroll],
  'img-src': ["'self'", 'data:'],
  'font-src': ["'self'"],
  'connect-src': ["'self'"],
  'manifest-src': ["'self'"],
  'worker-src': ["'self'"],
  'frame-ancestors': ["'none'"],
  'base-uri': ["'self'"],
  'object-src': ["'none'"],
  'form-action': ["'self'"],
};

export function buildCsp(directives: Record<string, string[]> = cspDirectives): string {
  return Object.entries(directives)
    .map(([name, values]) => `${name} ${values.join(' ')}`)
    .join('; ');
}

export function securityHeaders(): Record<string, string> {
  return {
    'Content-Security-Policy': buildCsp(),
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Strict-Transport-Security': 'max-age=63072000; includeSubDomains',
    'X-Frame-Options': 'DENY',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  };
}

export { MCP_ROUTE, WELL_KNOWN_OAUTH_ROUTE };

export function buildConfig(): { version: 3; routes: Route[] } {
  return {
    version: 3,
    routes: [
      { src: '^/.*$', headers: securityHeaders(), continue: true },
      { src: '^/sw\\.js$', headers: { 'Cache-Control': 'no-cache' }, continue: true },
      {
        src: '^/manifest\\.webmanifest$',
        headers: { 'Content-Type': 'application/manifest+json', 'Cache-Control': 'no-cache' },
        continue: true,
      },
      { src: API_ROUTE, dest: '/api' },
      // OAuth discovery (013 AC4): AS and protected-resource metadata are served by the function.
      { src: WELL_KNOWN_OAUTH_ROUTE, dest: '/api' },
      // MCP (013b): Streamable HTTP, bearer-authenticated, served by the function.
      { src: MCP_ROUTE, dest: '/api' },
      { handle: 'filesystem' },
      { src: '^/.*$', dest: '/index.html' },
    ],
  };
}

/** Merge the headers of every matching `continue` header route, in order. */
export function headersFor(path: string, routes: Route[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const r of routes) {
    if (!r.continue || !r.headers || !r.src || !new RegExp(r.src).test(path)) continue;
    Object.assign(out, r.headers);
  }
  return out;
}

export function funcConfig() {
  return {
    runtime: 'nodejs24.x',
    handler: 'index.mjs',
    launcherType: 'Nodejs',
    shouldAddHelpers: false,
    supportsResponseStreaming: true,
    // Next to Neon aws-eu-central-1 (Frankfurt), spec 010a.
    regions: ['fra1'],
  };
}

export const ESM_REQUIRE_BANNER =
  "import { createRequire as __prato_createRequire } from 'node:module'; const require = __prato_createRequire(import.meta.url);";

/**
 * Strings that must never appear in the production function bundle (spec 011c, AC7). PGlite is
 * matched by its package specifier: a bare `pglite` already occurs in pnpm store paths (peer-dep
 * suffixes such as `@electric-sql+pglite@…`) and in kysely's engine-less PGlite dialect (ADR-050).
 */
export const LEAK_MARKERS: readonly string[] = ['@electric-sql/pglite', SYNTHETIC_MARKER];

/** Pure. The markers found in `source`, case-insensitively, in `markers` order. */
export function bundleLeaks(source: string, markers: readonly string[]): string[] {
  const haystack = source.toLowerCase();
  return markers.filter((m) => haystack.includes(m.toLowerCase()));
}

/**
 * Replaces `server/foods/insa-bundled.ts` with the INSA table when the build produced one. In
 * `required` mode (Vercel) a missing file throws, so the build fails before any migration.
 */
export function insaBundlePlugin(insaPath: string, required: boolean): Plugin {
  return {
    name: 'insa-bundle',
    setup(b) {
      b.onLoad({ filter: /[\\/]server[\\/]foods[\\/]insa-bundled\.ts$/ }, () => {
        if (!existsSync(insaPath)) {
          if (required) throw new Error(`INSA table missing at build: ${insaPath}`);
          return undefined;
        }
        const json = readFileSync(insaPath, 'utf8');
        return { contents: `export const insaTable = ${json};`, loader: 'ts' };
      });
    },
  };
}

async function main(): Promise<void> {
  const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
  const required = decideInsaBuild(process.env).kind === 'fetch';
  const appDir = fileURLToPath(new URL('..', import.meta.url));
  const out = fileURLToPath(new URL('../../../.vercel/output', import.meta.url));
  const fn = `${out}/functions/api.func`;

  rmSync(out, { recursive: true, force: true });
  mkdirSync(fn, { recursive: true });
  cpSync(`${appDir}dist`, `${out}/static`, { recursive: true });
  await build({
    entryPoints: [`${appDir}server/vercel.ts`],
    outfile: `${fn}/index.mjs`,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    logLevel: 'warning',
    plugins: [insaBundlePlugin(`${repoRoot}${INSA_OUT}`, required)],
    // CommonJS dependencies (pg, @vercel/functions) `require()` Node built-ins; an ESM bundle needs
    // a real `require` for that.
    banner: { js: ESM_REQUIRE_BANNER },
  });
  writeFileSync(`${out}/config.json`, JSON.stringify(buildConfig(), null, 2));
  writeFileSync(`${fn}/.vc-config.json`, JSON.stringify(funcConfig(), null, 2));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main();
}
