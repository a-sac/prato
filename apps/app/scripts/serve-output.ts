import { createServer } from 'node:http';
import type { RequestListener } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ESM_REQUIRE_BANNER, type Route } from './vercel-output.ts';

/** Local emulation of the Vercel Build Output routing (only the features `buildConfig()` uses). */
export type Resolved =
  | { kind: 'function'; headers: Record<string, string> }
  | { kind: 'static'; path: string; headers: Record<string, string> };

export function resolveRoute(
  routes: Route[],
  pathname: string,
  hasFile: (path: string) => boolean,
): Resolved {
  const headers: Record<string, string> = {};
  let path = pathname;
  let fs = false;
  for (const r of routes) {
    if (r.handle === 'filesystem') {
      fs = true;
      const file = path === '/' ? '/index.html' : path;
      if (hasFile(file)) return { kind: 'static', path: file, headers };
      continue;
    }
    if (!r.src || !new RegExp(r.src).test(path)) continue;
    if (r.continue) {
      Object.assign(headers, r.headers);
      continue;
    }
    if (r.status === 404) return { kind: 'static', path: '/404', headers };
    if (r.dest === '/api') return { kind: 'function', headers };
    if (r.dest) path = r.dest;
    if (fs || r.dest) return { kind: 'static', path, headers };
  }
  return { kind: 'static', path: '/404', headers };
}

/** Absolute file path inside `root`, or null if the pathname escapes it. */
export function safeStaticPath(root: string, pathname: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (decoded.includes('\0')) return null;
  const base = resolve(root);
  const full = resolve(base, `.${decoded.startsWith('/') ? '' : '/'}${decoded}`);
  return full === base || full.startsWith(base + sep) ? full : null;
}

const types: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json',
  '.json': 'application/json',
};

const COMPRESSIBLE = new Set(['.html', '.js', '.css', '.svg', '.json', '.webmanifest']);

/** Request handler: static files and the API function, with the route headers merged in. */
export function createHandler(opts: {
  routes: Route[];
  staticDir: string;
  listener: RequestListener;
}): RequestListener {
  const { routes, staticDir, listener } = opts;
  const isFile = (p: string): boolean => {
    const full = safeStaticPath(staticDir, p);
    return full !== null && existsSync(full) && statSync(full).isFile();
  };
  return (req, res) => {
    const pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
    const result = resolveRoute(routes, pathname, isFile);
    if (result.kind === 'function') {
      for (const [k, v] of Object.entries(result.headers)) res.setHeader(k, v);
      listener(req, res);
      return;
    }
    const full = safeStaticPath(staticDir, result.path);
    if (full === null || !isFile(result.path)) {
      res.writeHead(404, { ...result.headers, 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    const ext = extname(full);
    const body = readFileSync(full);
    // Vercel compresses text assets at the edge; so does this emulation (spec 066i), or the LCP
    // project would measure raw bytes no visitor downloads.
    const gz = COMPRESSIBLE.has(ext) && /\bgzip\b/.test(String(req.headers['accept-encoding']));
    res.writeHead(200, {
      'Content-Type': types[ext] ?? 'application/octet-stream',
      ...(COMPRESSIBLE.has(ext) ? { Vary: 'Accept-Encoding' } : {}),
      ...(gz ? { 'Content-Encoding': 'gzip' } : {}),
      ...result.headers,
    });
    res.end(gz ? gzipSync(body) : body);
  };
}

export type ServeArgs = { port: number; api: 'function' | 'synthetic' } | { error: string };

/** Pure. `--api synthetic` (spec 011c) swaps the bundled function for the synthetic e2e API. */
export function parseArgs(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): ServeArgs {
  const portArg = argv.indexOf('--port');
  const port = portArg >= 0 ? Number(argv[portArg + 1]) : 4173;
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    return { error: 'Invalid --port value.' };
  const apiArg = argv.indexOf('--api');
  if (apiArg < 0) return { port, api: 'function' };
  if (argv[apiArg + 1] !== 'synthetic') return { error: 'Invalid --api value (only `synthetic`).' };
  if (env.VERCEL !== undefined) return { error: 'Refusing --api synthetic: VERCEL is set.' };
  return { port, api: 'synthetic' };
}

/** Bundles and seeds the synthetic API (011c AC3). Never on Vercel: `parseArgs` refuses first. */
async function syntheticListener(port: number): Promise<RequestListener> {
  const [{ build }, { getRequestListener }] = await Promise.all([
    import('esbuild'),
    import('@hono/node-server'),
  ]);
  const appDir = fileURLToPath(new URL('..', import.meta.url));
  const outfile = `${appDir}.e2e/api.mjs`;
  await build({
    entryPoints: [`${appDir}server/synthetic.ts`],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    logLevel: 'warning',
    external: ['@electric-sql/pglite'],
    banner: { js: ESM_REQUIRE_BANNER },
  });
  const { createSyntheticApi } = (await import(
    pathToFileURL(outfile).href
  )) as typeof import('../server/synthetic.ts');
  const app = await createSyntheticApi({
    origin: `http://127.0.0.1:${String(port)}`,
    migrationsFolder: `${appDir}server/db/migrations`,
  });
  const listener = getRequestListener(app.fetch);
  return (req, res) => {
    void listener(req, res);
  };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2), process.env);
  if ('error' in args) {
    console.error(args.error);
    process.exit(1);
  }
  const { port, api } = args;
  const override = process.env.PRATO_OUTPUT_DIR;
  const out = override
    ? `${resolve(override)}${sep}`
    : fileURLToPath(new URL('../../../.vercel/output/', import.meta.url));
  const configPath = `${out}config.json`;
  if (!existsSync(configPath)) {
    console.error('Build Output not found: run `pnpm build` first.');
    process.exit(1);
  }
  const { routes } = JSON.parse(readFileSync(configPath, 'utf8')) as { routes: Route[] };
  const listener =
    api === 'synthetic'
      ? await syntheticListener(port)
      : (
          (await import(pathToFileURL(`${out}functions/api.func/index.mjs`).href)) as {
            default: RequestListener;
          }
        ).default;
  const server = createServer(createHandler({ routes, staticDir: `${out}static`, listener }));
  // Listens only after the synthetic seed, so a health answer means A and B exist.
  server.listen(port, '127.0.0.1', () => {
    console.log(`serving .vercel/output on http://127.0.0.1:${String(port)}`);
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main();
}
