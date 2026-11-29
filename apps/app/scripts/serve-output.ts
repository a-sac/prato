import { createServer } from 'node:http';
import type { RequestListener } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { Route } from './vercel-output.ts';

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
    res.writeHead(200, {
      'Content-Type': types[extname(full)] ?? 'application/octet-stream',
      ...result.headers,
    });
    res.end(readFileSync(full));
  };
}

async function main(): Promise<void> {
  const portArg = process.argv.indexOf('--port');
  const port = portArg >= 0 ? Number(process.argv[portArg + 1]) : 4173;
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    console.error('Invalid --port value.');
    process.exit(1);
  }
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
  const mod = (await import(pathToFileURL(`${out}functions/api.func/index.mjs`).href)) as {
    default: RequestListener;
  };
  const server = createServer(
    createHandler({ routes, staticDir: `${out}static`, listener: mod.default }),
  );
  server.listen(port, '127.0.0.1', () => {
    console.log(`serving .vercel/output on http://127.0.0.1:${String(port)}`);
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main();
}
