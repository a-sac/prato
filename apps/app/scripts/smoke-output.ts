import { createServer } from 'node:http';
import type { RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  BANK_MARKERS,
  bundleLeaks,
  headersFor,
  LEAK_MARKERS,
  type Route,
} from './vercel-output.ts';

const entry = fileURLToPath(
  new URL('../../../.vercel/output/functions/api.func/index.mjs', import.meta.url),
);
const html = readFileSync(
  fileURLToPath(new URL('../../../.vercel/output/static/index.html', import.meta.url)),
  'utf8',
);
if (/<script(?![^>]*\ssrc=)[^>]*>/i.test(html) || /<style[\s>]/i.test(html)) {
  throw new Error('smoke failed: index.html contains an inline <script> or <style>');
}

const need = (cond: boolean, msg: string): void => {
  if (!cond) throw new Error(`smoke failed: ${msg}`);
};
// The synthetic e2e/dev API (PGlite, public secret) must never ship (011c AC7).
const leaks = bundleLeaks(readFileSync(entry, 'utf8'), LEAK_MARKERS);
need(leaks.length === 0, `the API function bundles ${leaks.join(', ')}`);
const staticDir = fileURLToPath(new URL('../../../.vercel/output/static/', import.meta.url));
// The recipe bank is server-only: in the function, in no client file (027 AC9).
need(
  bundleLeaks(readFileSync(entry, 'utf8'), BANK_MARKERS).length === BANK_MARKERS.length,
  'the API function does not bundle the recipe bank',
);
for (const f of readdirSync(staticDir, { recursive: true, encoding: 'utf8' })) {
  if (!/\.(js|mjs|css|html|json|webmanifest)$/.test(f)) continue;
  const found = bundleLeaks(readFileSync(`${staticDir}${f}`, 'utf8'), BANK_MARKERS);
  need(found.length === 0, `client file ${f} contains recipe bank data (${found.join(', ')})`);
}

for (const re of [
  /<link rel="manifest" href="[^"]+"/,
  /<link rel="icon" href="\/favicon\.svg"/,
  /<link rel="icon" href="\/favicon\.ico"/,
  /<link rel="apple-touch-icon" href="\/apple-touch-icon-180x180\.png"/,
  /<meta name="apple-mobile-web-app-capable" content="yes"/,
  /<meta name="mobile-web-app-capable" content="yes"/,
  /<meta name="apple-mobile-web-app-title" content="[^"%]+"/,
  /<meta name="apple-mobile-web-app-status-bar-style" content="default"/,
  /<meta name="color-scheme" content="light dark"/,
  /<meta name="text-scale" content="scale"/,
  /<meta name="viewport" content="[^"]*viewport-fit=cover/,
  /<meta name="theme-color" media="\(prefers-color-scheme: light\)" content="#[0-9a-f]{6}"/,
  /<meta name="theme-color" media="\(prefers-color-scheme: dark\)" content="#[0-9a-f]{6}"/,
]) {
  need(re.test(html), `index.html is missing ${String(re)}`);
}

const cssFiles = readdirSync(`${staticDir}assets`).filter((f) => f.endsWith('.css'));
need(
  cssFiles.some((f) =>
    readFileSync(`${staticDir}assets/${f}`, 'utf8').includes('-apple-system-body'),
  ),
  'built CSS lost the -apple-system-body (iOS Dynamic Type) block',
);

need(
  !/<meta name="viewport"[^>]*(maximum-scale|user-scalable)/.test(html),
  'viewport meta blocks zoom',
);

const manifest = JSON.parse(readFileSync(`${staticDir}manifest.webmanifest`, 'utf8')) as {
  lang: string;
  icons: { src: string }[];
};
need(manifest.lang === 'pt-PT', 'manifest lang is not pt-PT');
for (const icon of manifest.icons)
  need(existsSync(`${staticDir}${icon.src}`), `missing ${icon.src}`);
need(existsSync(`${staticDir}sw.js`), 'missing sw.js');
need(
  readdirSync(staticDir).some((f) => /^workbox-.*\.js$/.test(f)),
  'missing workbox-*.js',
);
const sw = readFileSync(`${staticDir}sw.js`, 'utf8');
for (const src of ['^\\/api(?:[/?]|$)', '^\\/mcp(?:[/?]|$)', '^\\/\\.well-known\\/']) {
  need(sw.includes(src), `sw.js lacks denylist ${src}`);
}
const precache = [...sw.matchAll(/url:\s*"([^"]+)"/g)].map((m) => m[1] ?? '');
need(precache.length > 0, 'sw.js has no precache entries');
for (const url of precache) {
  need(!/^\/?(api|mcp)/.test(url), `sw.js precaches ${url}`);
}

const config = JSON.parse(
  readFileSync(
    fileURLToPath(new URL('../../../.vercel/output/config.json', import.meta.url)),
    'utf8',
  ),
) as { routes: Route[] };
const swHeaders = headersFor('/sw.js', config.routes);
need(swHeaders['Cache-Control'] === 'no-cache', '/sw.js is not no-cache');
need('Content-Security-Policy' in swHeaders, '/sw.js lacks security headers');
const mHeaders = headersFor('/manifest.webmanifest', config.routes);
need(
  mHeaders['Content-Type'] === 'application/manifest+json' &&
    mHeaders['Cache-Control'] === 'no-cache',
  'manifest headers wrong',
);
need(
  !('Cache-Control' in headersFor('/api/health', config.routes)),
  '/api/health got Cache-Control',
);

// The build smoke never contacts a database, even on Vercel where DATABASE_URL is set (010a AC8).
delete process.env.DATABASE_URL;
const mod = (await import(entry)) as { default: RequestListener };
const server = createServer(mod.default);
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

try {
  const { port } = server.address() as AddressInfo;
  const res = await fetch(`http://127.0.0.1:${String(port)}/api/health`);
  const body = (await res.json()) as Record<string, unknown>;
  const ok =
    res.status === 200 &&
    (res.headers.get('content-type') ?? '').includes('application/json') &&
    body.status === 'ok' &&
    body.domain === 'ok' &&
    typeof body.commit === 'string' &&
    body.db === 'unconfigured' &&
    body.auth === 'unconfigured';
  if (!ok) throw new Error(`smoke failed: ${String(res.status)} ${JSON.stringify(body)}`);
  console.log('smoke ok: /api/health', JSON.stringify(body));
  // The MCP SDK and its gate are bundled (013b): unconfigured, `/mcp` answers a JSON-RPC 503.
  const mcp = await fetch(`http://127.0.0.1:${String(port)}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}',
  });
  const mcpBody = (await mcp.json()) as { jsonrpc?: unknown };
  if (mcp.status !== 503 || mcpBody.jsonrpc !== '2.0') {
    throw new Error(`smoke failed: /mcp ${String(mcp.status)}`);
  }
  console.log('smoke ok: /mcp 503 unconfigured');
} catch (err) {
  console.error(err);
  process.exitCode = 1;
} finally {
  server.close();
}
