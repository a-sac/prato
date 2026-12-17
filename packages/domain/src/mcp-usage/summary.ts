import { addDays, localIsoDate, type IsoDate } from '../dates';
import { estimateTokensFromBytes } from './estimate';

/** The six recorded MCP methods (spec 015). */
export type UsageRpc =
  'initialize' | 'server/discover' | 'tools/list' | 'tools/call' | 'prompts/list' | 'prompts/get';

export interface UsageEvent {
  atMs: number;
  rpc: UsageRpc;
  tool: string | null;
  action: string | null;
  bytesIn: number;
  bytesOut: number;
}

export interface UsageToolRow {
  tool: string;
  action: string | null;
  calls: number;
  tokens: number;
}

export interface UsageSummary {
  days: number;
  from: IsoDate;
  to: IsoDate;
  /** Always true: the numbers are estimates from byte sizes, shown with "≈". */
  estimated: true;
  calls: number;
  /** Over every recorded request in the window, setup included. */
  tokens: { toClaude: number; fromClaude: number };
  byTool: UsageToolRow[];
  otherCalls: number;
  setup: { requests: number; tokens: number };
  byDay: { date: IsoDate; calls: number; tokens: number }[];
}

const MAX_TOOL_ROWS = 8;

export function summariseUsage(
  events: readonly UsageEvent[],
  opts: { nowMs: number; timeZone: string; days: number },
): UsageSummary {
  const { nowMs, timeZone, days } = opts;
  const to = localIsoDate(nowMs, timeZone);
  const from = addDays(to, -(days - 1));
  const byDay = new Map<IsoDate, { calls: number; bytes: number }>();
  for (let i = 0; i < days; i++) byDay.set(addDays(from, i), { calls: 0, bytes: 0 });

  const tools = new Map<
    string,
    { tool: string; action: string | null; calls: number; bytes: number }
  >();
  let calls = 0;
  let bytesIn = 0;
  let bytesOut = 0;
  let setupRequests = 0;
  let setupBytes = 0;

  for (const e of events) {
    const day = byDay.get(localIsoDate(e.atMs, timeZone));
    if (!day) continue;
    const bytes = e.bytesIn + e.bytesOut;
    bytesIn += e.bytesIn;
    bytesOut += e.bytesOut;
    if (e.rpc !== 'tools/call') {
      setupRequests += 1;
      setupBytes += bytes;
      continue;
    }
    calls += 1;
    day.calls += 1;
    day.bytes += bytes;
    const tool = e.tool ?? 'unknown';
    const key = `${tool}\u0000${e.action ?? ''}\u0001${e.action === null ? 'n' : 's'}`;
    const row = tools.get(key) ?? { tool, action: e.action, calls: 0, bytes: 0 };
    row.calls += 1;
    row.bytes += bytes;
    tools.set(key, row);
  }

  const sorted = [...tools.values()].sort(
    (a, b) =>
      b.calls - a.calls ||
      (a.tool < b.tool ? -1 : a.tool > b.tool ? 1 : 0) ||
      (a.action ?? '').localeCompare(b.action ?? '', 'en') ||
      (a.action === null ? 0 : 1) - (b.action === null ? 0 : 1),
  );
  const shown = sorted.slice(0, MAX_TOOL_ROWS);
  const otherCalls = sorted.slice(MAX_TOOL_ROWS).reduce((n, r) => n + r.calls, 0);

  return {
    days,
    from,
    to,
    estimated: true,
    calls,
    tokens: {
      toClaude: estimateTokensFromBytes(bytesOut),
      fromClaude: estimateTokensFromBytes(bytesIn),
    },
    byTool: shown.map((r) => ({
      tool: r.tool,
      action: r.action,
      calls: r.calls,
      tokens: estimateTokensFromBytes(r.bytes),
    })),
    otherCalls,
    setup: { requests: setupRequests, tokens: estimateTokensFromBytes(setupBytes) },
    byDay: [...byDay.entries()].map(([date, d]) => ({
      date,
      calls: d.calls,
      tokens: estimateTokensFromBytes(d.bytes),
    })),
  };
}
