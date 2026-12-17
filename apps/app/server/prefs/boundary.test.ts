/**
 * Spec 028 Privacy and Token budget (028b): food prefs are app-only. In production server code,
 * only `server/prefs/store.ts` and the trusted planner (`server/db/weeks.ts`) read the
 * `food_prefs` table; only the prefs route imports the store's writers (others take only the
 * caller-only read hooks or the error class); and nothing under
 * `server/mcp/**` reaches the store except through the caller-only `ownSensitivities` hook.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const APP = new URL('../../', import.meta.url);

/** Production `.ts` files under `dir`: no tests and no test-support directories. */
function productionFiles(dir: URL): string[] {
  const out: string[] = [];
  for (const f of readdirSync(dir)) {
    const u = new URL(f, dir);
    if (statSync(u).isDirectory()) {
      if (f === 'test' || f === '__tests__' || f === 'node_modules') continue;
      out.push(...productionFiles(new URL(`${f}/`, dir)));
    } else if (/\.tsx?$/.test(f) && !/\.(test|spec)\.tsx?$/.test(f)) {
      out.push(u.pathname.slice(APP.pathname.length));
    }
  }
  return out;
}

const files = productionFiles(new URL('server/', APP));
const text = (f: string) => readFileSync(new URL(f, APP), 'utf8');
const matching = (re: RegExp) => files.filter((f) => re.test(text(f)));

/** Every import statement of `prefs/store` in a file, as written. */
const storeImports = (f: string) =>
  [...text(f).matchAll(/import\s+([^;]*?)\s+from\s+['"][^'"]*prefs\/store(\.ts)?['"]/g)].map(
    (m) => m[1] ?? '',
  );

describe('food prefs boundary (028b)', () => {
  it('walks the server, incl. MCP', () => {
    expect(files).toContain('server/prefs/store.ts');
    expect(files).toContain('server/mcp/tools/context.ts');
  });

  it('only the store and the trusted planner address the food_prefs table', () => {
    expect(matching(/['"]food_prefs['"]|\bfoodPrefs\b/).sort()).toEqual([
      'server/db/schema.ts',
      'server/db/scoped.ts',
      'server/db/weeks.ts',
      'server/prefs/store.ts',
    ]);
  });

  it('MCP reaches the store only through ownSensitivities; only the prefs route reads or writes', () => {
    const hookOnly = (clause: string) => /^\{\s*ownSensitivities\s*\}$/.test(clause);
    for (const f of files.filter((x) => x.startsWith('server/mcp/')))
      for (const clause of storeImports(f)) expect(hookOnly(clause), f).toBe(true);
    // Elsewhere: the caller-only read hooks (no person argument, `sdb.own` only) and the error class.
    const OWN_ONLY = /^(ownSensitivities|ownAvoidPrefs|ownFoodPrefs|StoredPrefsInvalid)$/;
    const ownOnly = (clause: string) => {
      const m = /^\{([^}]*)\}$/.exec(clause.trim());
      const names = (m?.[1] ?? '')
        .split(',')
        .map((n) => n.trim())
        .filter(Boolean);
      return names.length > 0 && names.every((n) => OWN_ONLY.test(n));
    };
    // Anything beyond those (read, write, plan check) is the prefs route's alone.
    expect(files.filter((f) => storeImports(f).some((c) => !ownOnly(c)))).toEqual([
      'server/routes/prefs.ts',
    ]);
  });
});
