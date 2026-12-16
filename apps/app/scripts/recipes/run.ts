import { mkdirSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

// Node cannot resolve the domain's extensionless imports, so bundle the CLI first.
const root = fileURLToPath(new URL('../../../../', import.meta.url));
const outfile = `${root}.cache/recipes/summary.mjs`;
mkdirSync(`${root}.cache/recipes`, { recursive: true });
await build({
  entryPoints: [fileURLToPath(new URL('./summary.ts', import.meta.url))],
  outfile,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  logLevel: 'warning',
});
const { main } = (await import(pathToFileURL(outfile).href)) as typeof import('./summary.ts');
process.exitCode = main(process.argv.slice(2), root, (l) => process.stdout.write(`${l}\n`));
