import { mkdirSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

// Node cannot resolve the domain's extensionless imports, so bundle the CLI first.
const root = fileURLToPath(new URL('../../../../', import.meta.url));
const outfile = `${root}.cache/foods/cli.mjs`;
mkdirSync(`${root}.cache/foods`, { recursive: true });
await build({
  entryPoints: [fileURLToPath(new URL('./cli.ts', import.meta.url))],
  outfile,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  logLevel: 'warning',
  banner: {
    js: "import { createRequire as cjsRequire } from 'node:module'; const require = cjsRequire(import.meta.url);",
  },
});
const { main } = (await import(pathToFileURL(outfile).href)) as typeof import('./cli.ts');
process.exitCode = await main(process.argv.slice(2), root, {
  out: (l) => process.stdout.write(`${l}\n`),
  err: (l) => process.stderr.write(`${l}\n`),
});
