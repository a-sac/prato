/**
 * `log` (spec 025h, ADR-039): the user's Claude records what they ate or took. 025h ships only
 * `action: "supplement"` (050 adds `meal`). It logs by name through 025f's store with source
 * `claude`; an unknown name returns the caller's active names, and `create: true` adds the item as
 * `self` / anytime / as needed (not prescribed) before logging. Claude can never set the source,
 * timing or frequency, stop, edit or delete: those are app-only. Records only: nothing here ever
 * comments on a supplement or a dose (safety 1, 4). Every read and write is the caller's own rows
 * (`sdb.own`); responses carry the caller's names as JSON strings with `<`/`>` as `\u003c`/`\u003e`.
 */
import {
  DOSE_UNITS,
  isActiveOn,
  isPrescribed,
  type IsoDate,
  localIsoDate,
  matchByName,
  supplementDigest,
  supplementKey,
  type Supplement,
} from '@prato/domain';
import type { CallToolResult, McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod';
import { errorLogLine } from '../../http/errors.ts';
import {
  createSupplement,
  listSupplements,
  logsOn,
  type SupplementIssue,
  type SupplementStoreDb,
  windowIssue,
  writeLog,
} from '../../supplements/store.ts';
import type { ToolDeps } from '../server.ts';
import { toolError } from './context.ts';

export const LOG_ACTIONS = ['supplement'] as const;

export const logInput = z.strictObject({
  action: z.enum(LOG_ACTIONS),
  name: z.string().max(60),
  status: z.enum(['taken', 'skipped', 'clear']).optional(),
  date: z.string().optional(),
  create: z.boolean().optional(),
  // `unit` is checked by the domain (025 AC2); a unit error returns `units` (keeps the def small).
  dose: z.strictObject({ amount: z.number(), unit: z.string() }).optional(),
});

type LogArgs = z.infer<typeof logInput>;

/** Shown once, when Claude adds an item (owner note, ADR-039): neutral, never a judgement. */
export const NOT_IN_PLAN_NOTE =
  "Not in the user's dietitian plan; they may want to confirm it with the dietitian.";

/** Compact JSON with no raw `<`/`>` (only inside strings, where the escapes are equivalent). */
const text = (body: unknown, isError = false): CallToolResult => ({
  ...(isError ? { isError: true } : {}),
  content: [
    {
      type: 'text',
      text: JSON.stringify(body).replace(/</g, '\\u003c').replace(/>/g, '\\u003e'),
    },
  ],
});

const flat = (i: SupplementIssue) => ({ code: i.code, path: i.path, ...i.params });
const invalid = (issues: readonly SupplementIssue[]) =>
  text(
    {
      ok: false,
      error: 'invalid',
      issues: issues.map(flat),
      ...(issues.some((i) => i.path === 'spec.dose.unit') ? { units: DOSE_UNITS } : {}),
    },
    true,
  );

/** The caller's active names on `today`, in name-key order. */
function activeNames(items: readonly Supplement[], today: IsoDate): string[] {
  return items
    .filter((s) => isActiveOn(s, today))
    .map((s) => s.spec.name)
    .sort((a, b) => {
      const ka = supplementKey(a);
      const kb = supplementKey(b);
      return ka < kb ? -1 : ka > kb ? 1 : 0;
    });
}

const unknown = (items: readonly Supplement[], today: IsoDate) =>
  text({ ok: false, error: 'unknownSupplement', known: activeNames(items, today) }, true);

type Resolved =
  { ok: true; item: Supplement; created: boolean } | { ok: false; res: CallToolResult };

/** Finds the item by name or, with `create`, adds it as not prescribed. */
async function resolveItem(
  sdb: SupplementStoreDb,
  args: LogArgs,
  name: string,
  items: readonly Supplement[],
  today: IsoDate,
): Promise<Resolved> {
  const found = matchByName(items, name);
  if (found) return { ok: true, item: found, created: false };
  if (args.create !== true || args.status === 'clear') {
    return { ok: false, res: unknown(items, today) };
  }
  const spec = {
    name,
    ...(args.dose ? { dose: args.dose } : {}),
    timing: { at: 'anytime' },
    frequency: { kind: 'asNeeded' },
  };
  const made = await createSupplement(sdb, spec, 'self');
  if (made.ok) return { ok: true, item: made.value, created: true };
  if (made.error === 'invalid') {
    // A concurrent create of the same name won: log against it (the partial unique index, 025f).
    if (made.issues.some((i) => i.code === 'duplicateName')) {
      const again = matchByName(await listSupplements(sdb), name);
      if (again) return { ok: true, item: again, created: false };
    }
    return { ok: false, res: invalid(made.issues) };
  }
  return { ok: false, res: unknown(items, today) };
}

export async function logResult(deps: ToolDeps, args: LogArgs): Promise<CallToolResult> {
  const sdb = await deps.sdb();
  if (!sdb) return toolError('no_household');
  const today = localIsoDate(deps.clock().getTime(), deps.timeZone);
  const date = args.date ?? today;
  const bad = windowIssue(date, today);
  if (bad) return invalid([bad]);
  const name = args.name.trim();
  const items = await listSupplements(sdb);
  const resolved = await resolveItem(sdb, args, name, items, today);
  if (!resolved.ok) return resolved.res;
  const { item, created } = resolved;
  const status = args.status === 'clear' ? null : (args.status ?? 'taken');
  const written = await writeLog(sdb, { supplementId: item.id, date, status }, today, 'claude');
  if (!written.ok) {
    return written.error === 'invalid'
      ? invalid(written.issues)
      : unknown(await listSupplements(sdb), today);
  }
  const [after, logs] = await Promise.all([listSupplements(sdb), logsOn(sdb, today)]);
  const counts = supplementDigest(after, logs, today, null) ?? { due: 0, taken: 0, skipped: 0 };
  return text({
    ok: true,
    date,
    status,
    item: { name: item.spec.name, prescribed: isPrescribed(item), created },
    today: { due: counts.due, taken: counts.taken, skipped: counts.skipped },
    ...(created ? { note: NOT_IN_PLAN_NOTE } : {}),
  });
}

export function registerLogTool(server: McpServer, deps: ToolDeps): void {
  server.registerTool(
    'log',
    {
      title: 'Log',
      description:
        "Log a supplement the signed-in user took or skipped. Logs by name; an unknown name returns the user's list; create=true adds it as not prescribed only after the user confirms. Records only: never suggest starting, stopping or changing a supplement or dose.",
      inputSchema: logInput,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      try {
        return await logResult(deps, args);
      } catch (e) {
        // Name and SQLSTATE only (012 AC10): never a supplement name or dose.
        console.error(errorLogLine(e));
        return toolError('internal');
      }
    },
  );
}
