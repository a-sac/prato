import { mkdirSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

// Node cannot resolve the domain's extensionless imports, so bundle the check first. pdf.js and
// Tesseract.js stay external (they load their own files at run time). Owner-run only (spec 062f).
const appDir = fileURLToPath(new URL('../', import.meta.url));
const outfile = `${appDir}.cache/receipts-check.mjs`;
mkdirSync(`${appDir}.cache`, { recursive: true });
await build({
  entryPoints: [fileURLToPath(new URL('./receipts-check.ts', import.meta.url))],
  outfile,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  logLevel: 'warning',
  external: ['pdfjs-dist', 'tesseract.js', '@tesseract.js-data/por'],
});
const { main } = (await import(
  pathToFileURL(outfile).href
)) as typeof import('./receipts-check.ts');
process.exitCode = await main(
  process.argv.slice(2),
  (l) => process.stdout.write(`${l}\n`),
  (l) => process.stderr.write(`${l}\n`),
);
