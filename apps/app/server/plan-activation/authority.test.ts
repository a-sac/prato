/**
 * Spec 023 AC11 (safety 2): plan activation is contained. In production code (server and client),
 * only `server/plan-activation/activate.ts` references the domain `activateDraft`, and only
 * `server/routes/plan.ts` imports that module. Replaces 022a's ban in `server/plan-rules`; MCP
 * (`server/mcp/**`) and the plan store (`server/plan-rules/**`) reach neither.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const APP = new URL('../../', import.meta.url);

/** Production `.ts`/`.tsx` files under `dir`: no tests and no test-support directories. */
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

const files = [
  ...productionFiles(new URL('server/', APP)),
  ...productionFiles(new URL('src/', APP)),
];
const matching = (re: RegExp) =>
  files.filter((f) => re.test(readFileSync(new URL(f, APP), 'utf8')));

describe('AC11 activation authority', () => {
  it('walks the server and the client', () => {
    expect(files).toContain('server/routes/plan.ts');
    expect(files).toContain('server/mcp/tools/plan-rules.ts');
    expect(files).toContain('server/plan-rules/store.ts');
    expect(files).toContain('src/main.tsx');
  });

  it('only the activation module references activateDraft', () => {
    expect(matching(/\bactivateDraft\b/)).toEqual(['server/plan-activation/activate.ts']);
  });

  it('only the plan routes import the activation module', () => {
    expect(matching(/plan-activation\/activate(\.ts)?['"]/)).toEqual(['server/routes/plan.ts']);
  });
});
