/**
 * `body` (spec 025b3, designed in 025b): the caller's own body measurements, estimate profile and
 * estimated targets. `status` reads the estimate ranges (025b AC7) with their review status and
 * the last entry date; `measure` records a dated measurement (source `claude`) and/or merges the
 * estimate profile, through 025b1's store. Review status is the person's claim in the app
 * (ADR-038): this tool never sets it, and a profile change resets it (025b AC9). Every read and
 * write is the caller's own rows (`sdb.own`); there is no person argument. Responses carry
 * numbers, codes and dates; `<`/`>` are written as JSON escapes. Nothing here logs a value.
 */
import {
  DAILY_ACTIVITIES,
  type DayEstimate,
  ESTIMATE_BOUNDS,
  ESTIMATE_GOALS,
  escapeTags,
  INTENSITIES,
  type IsoDate,
  localIsoDate,
  SESSION_KINDS,
  validateMeasurement,
} from '@prato/domain';
import type { CallToolResult, McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod';
import { errorLogLine } from '../../http/errors.ts';
import {
  currentEstimate,
  type EstimateView,
  getMeasurement,
  listMeasurements,
  type MeasurementStoreDb,
  putMeasurement,
  putProfile,
  readProfile,
  type StoreIssue,
} from '../../measurements/store.ts';
import type { ToolDeps } from '../server.ts';
import { toolError } from './context.ts';

export const BODY_ACTIONS = ['status', 'measure'] as const;

export const bodyInput = z.strictObject({
  action: z.enum(BODY_ACTIONS),
  detail: z.enum(['brief', 'full']).optional(),
  date: z.string().optional(),
  weightKg: z.number().optional(),
  bodyFatPct: z.number().optional(),
  waistCm: z.number().optional(),
  // A plain object keeps the definition small; 025b's domain does the real parsing.
  profile: z.looseObject({}).optional(),
});

type BodyArgs = z.infer<typeof bodyInput>;

/** Arguments each action accepts besides `action`; any other present key is `badShape`. */
const ACTION_KEYS = {
  status: ['detail'],
  measure: ['date', 'weightKg', 'bodyFatPct', 'waistCm', 'profile'],
} as const;
const ARG_KEYS = ['detail', 'date', 'weightKg', 'bodyFatPct', 'waistCm', 'profile'] as const;
const VALUE_KEYS = ['weightKg', 'bodyFatPct', 'waistCm'] as const;

/** Profile keys Claude may send (025b AC2 plus the stated goal, ADR-038). Never `review`. */
const PROFILE_KEYS = [
  'sex',
  'birthYear',
  'heightCm',
  'dailyActivity',
  'trainingDay',
  'trainingDaysPerWeek',
  'goal',
  'sportContext',
] as const;

/** Returned with profile issues, so Claude can resend a correct profile. */
export const BODY_PROFILE_SHAPE =
  `{sex:"female"|"male",birthYear:int (age 18-100),heightCm:120-230 step 0.5,` +
  `dailyActivity:${DAILY_ACTIVITIES.map((s) => `"${s}"`).join('|')},` +
  `trainingDay:[{kind:${SESSION_KINDS.map((s) => `"${s}"`).join('|')},minutes:10-240 int,` +
  `intensity:${INTENSITIES.map((s) => `"${s}"`).join('|')}}] (≤3, ≤300 min; [] if no training),` +
  `trainingDaysPerWeek:0-7 (0 iff trainingDay is []),` +
  `goal?:${ESTIMATE_GOALS.map((s) => `"${s}"`).join('|')}|null,sportContext?:string|null}`;

/** Latest entries in `detail: "full"`. */
const FULL_ENTRIES = 14;

const render = (body: unknown, isError = false): CallToolResult => ({
  ...(isError ? { isError: true } : {}),
  content: [{ type: 'text', text: escapeTags(JSON.stringify(body)) }],
});

const flat = (i: StoreIssue, prefix = '') => ({
  code: i.code,
  path: prefix === '' ? i.path : i.path === '' ? prefix : `${prefix}.${i.path}`,
  ...i.params,
});

/** Issues returned at most; the rest are only counted, so an error stays within the brief budget. */
const MAX_ISSUES = 20;

const invalid = (issues: readonly ReturnType<typeof flat>[], shape = false) =>
  render(
    {
      ok: false,
      error: 'invalid',
      issues: issues.slice(0, MAX_ISSUES),
      ...(issues.length > MAX_ISSUES ? { moreIssues: issues.length - MAX_ISSUES } : {}),
      ...(shape ? { shape: BODY_PROFILE_SHAPE } : {}),
    },
    true,
  );

const day = (d: DayEstimate) => ({
  kcal: [d.kcal.min, d.kcal.max],
  proteinG: [d.proteinG.min, d.proteinG.max],
});

/** The brief status: ranges only (never a single number), review status, last entry date. */
function brief(view: EstimateView, lastEntry: IsoDate | null) {
  if (view.status === 'needsInput') {
    return { status: view.status, missing: view.missing, lastEntry };
  }
  if (view.status === 'unavailable') return { status: view.status, lastEntry };
  const e = view.estimate;
  return {
    status: 'ok',
    review: e.daily.rest.kcal.reviewStatus,
    rest: day(e.daily.rest),
    ...(e.daily.training ? { training: day(e.daily.training) } : {}),
    flags: e.flags,
    ...(e.basis.bodyFatUsed ? { bodyFatDays: e.basis.bodyFatUsed.ageDays } : {}),
    lastEntry,
  };
}

async function statusBody(sdb: MeasurementStoreDb, today: IsoDate, detail: 'brief' | 'full') {
  const n = detail === 'full' ? FULL_ENTRIES : 1;
  const [view, entries] = await Promise.all([
    currentEstimate(sdb, today),
    listMeasurements(sdb, n),
  ]);
  const out = { v: 1, ...brief(view, entries[0]?.date ?? null) };
  if (detail === 'brief') return out;
  return {
    ...out,
    ...(view.status === 'ok' ? { bmr: view.estimate.bmr, basis: view.estimate.basis } : {}),
    profile: await readProfile(sdb, today),
    entries,
  };
}

/** A present argument the action does not take, as `badShape` at its name. */
function strayArgs(args: BodyArgs) {
  const allowed: readonly string[] = ACTION_KEYS[args.action];
  return ARG_KEYS.filter((k) => args[k] !== undefined && !allowed.includes(k)).map((k) => ({
    code: 'badShape' as const,
    path: k,
  }));
}

async function measureResult(
  sdb: MeasurementStoreDb,
  args: BodyArgs,
  today: IsoDate,
): Promise<CallToolResult> {
  const date = args.date ?? today;
  const values = Object.fromEntries(
    VALUE_KEYS.filter((k) => args[k] !== undefined).map((k) => [k, args[k]]),
  );
  const hasValues = Object.keys(values).length > 0;
  // Values are checked before anything is written, so a bad value never leaves a saved profile.
  if (hasValues || !args.profile) {
    const v = validateMeasurement({ date, ...values }, today);
    if (!v.ok) return invalid((v.issues ?? []).map((i) => flat(i)));
  }
  if (args.profile) {
    // Bounded here, before the domain: an unknown key is one `badShape` at `profile` (its name is
    // never echoed) and an oversized `trainingDay` is one `tooMany`, so the error stays small.
    const keys = Object.keys(args.profile);
    if (keys.some((k) => !(PROFILE_KEYS as readonly string[]).includes(k))) {
      return invalid([{ code: 'badShape', path: 'profile' }], true);
    }
    const sessions: unknown = args.profile.trainingDay;
    const maxSessions = ESTIMATE_BOUNDS.session.maxSessions;
    if (Array.isArray(sessions) && sessions.length > maxSessions) {
      const issue: StoreIssue = {
        code: 'tooMany',
        path: 'trainingDay',
        params: { max: maxSessions },
      };
      return invalid([flat(issue, 'profile')], true);
    }
    // Merged over the stored profile: a partial update keeps the other fields and the goal.
    const prev = await readProfile(sdb, today);
    const p = await putProfile(sdb, { ...prev, ...args.profile }, today);
    if (!p.ok)
      return invalid(
        p.issues.map((i) => flat(i, 'profile')),
        true,
      );
  }
  let saved = null;
  if (hasValues) {
    // Merged per value over the day's entry: a value not sent (say, an app-entered body fat) stays.
    const prev = await getMeasurement(sdb, date);
    const kept = prev
      ? Object.fromEntries(VALUE_KEYS.filter((k) => prev[k] !== null).map((k) => [k, prev[k]]))
      : {};
    const m = await putMeasurement(sdb, date, { ...kept, ...values }, today, 'claude');
    if (!m.ok) return invalid(m.issues.map((i) => flat(i)));
    saved = m.value;
  }
  const [view, last] = await Promise.all([currentEstimate(sdb, today), listMeasurements(sdb, 1)]);
  const estimate = brief(view, last[0]?.date ?? null);
  return render({ ok: true, saved, profile: args.profile !== undefined, estimate });
}

export async function bodyResult(deps: ToolDeps, args: BodyArgs): Promise<CallToolResult> {
  const sdb = await deps.sdb();
  if (!sdb) return toolError('no_household');
  const stray = strayArgs(args);
  if (stray.length > 0) return invalid(stray);
  const today = localIsoDate(deps.clock().getTime(), deps.timeZone);
  if (args.action === 'status') return render(await statusBody(sdb, today, args.detail ?? 'brief'));
  return measureResult(sdb, args, today);
}

export function registerBodyTool(server: McpServer, deps: ToolDeps): void {
  server.registerTool(
    'body',
    {
      description:
        'Your own body data. status: estimated maintenance kcal/protein ranges, review status, last entry. measure: weight, body fat, waist for a date (default today) and/or profile. Estimates are not dietitian targets: never propose targets or portions. Review is app-only.',
      inputSchema: bodyInput,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      try {
        return await bodyResult(deps, args);
      } catch (e) {
        // Name and SQLSTATE only (012 AC10): never a measurement or profile value.
        console.error(errorLogLine(e));
        return toolError('internal');
      }
    },
  );
}
