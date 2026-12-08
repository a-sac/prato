import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

/** Files under `dir` (recursively) whose bytes contain `pin`. The INSA pin is a sentinel (021b AC4). */
export function scanStatic(dir: string, pin: string): string[] {
  const hits: string[] = [];
  const walk = (d: string): void => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (readFileSync(p).includes(pin)) hits.push(p);
    }
  };
  walk(dir);
  return hits;
}
