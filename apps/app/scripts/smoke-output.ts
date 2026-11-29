import { createServer } from 'node:http';
import type { RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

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
    typeof body.commit === 'string';
  if (!ok) throw new Error(`smoke failed: ${String(res.status)} ${JSON.stringify(body)}`);
  console.log('smoke ok: /api/health', JSON.stringify(body));
} catch (err) {
  console.error(err);
  process.exitCode = 1;
} finally {
  server.close();
}
