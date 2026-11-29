import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

export interface Route {
  src?: string;
  dest?: string;
  handle?: string;
}

export function buildConfig(): { version: 3; routes: Route[] } {
  return {
    version: 3,
    routes: [
      { src: '^/api(?:/.*)?$', dest: '/api' },
      { handle: 'filesystem' },
      { src: '^/.*$', dest: '/index.html' },
    ],
  };
}

export function funcConfig() {
  return {
    runtime: 'nodejs24.x',
    handler: 'index.mjs',
    launcherType: 'Nodejs',
    shouldAddHelpers: false,
    supportsResponseStreaming: true,
  };
}

async function main(): Promise<void> {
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
  });
  writeFileSync(`${out}/config.json`, JSON.stringify(buildConfig(), null, 2));
  writeFileSync(`${fn}/.vc-config.json`, JSON.stringify(funcConfig(), null, 2));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main();
}
