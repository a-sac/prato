import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { localIsoDate } from '../dates';
import { estimateTokensFromBytes, usageCutoffMs } from './estimate';
import { summariseUsage, type UsageEvent, type UsageRpc } from './summary';

const RPCS: UsageRpc[] = [
  'initialize',
  'server/discover',
  'tools/list',
  'tools/call',
  'prompts/list',
  'prompts/get',
];
const NOW = Date.parse('2026-12-10T12:00:00Z');
const TZ = 'Europe/Lisbon';
const DAY = 86_400_000;

const event = fc.record({
  atMs: fc.integer({ min: NOW - 40 * DAY, max: NOW + DAY }),
  rpc: fc.constantFrom(...RPCS),
  tool: fc.option(
    fc.constantFrom(
      'context',
      'plan_rules',
      'log',
      'recipes',
      'a',
      'b',
      'c',
      'd',
      'e',
      'f',
      'g',
      'h',
      'i',
      'unknown',
    ),
    { nil: null },
  ),
  action: fc.option(fc.constantFrom('get', 'add', 'other'), { nil: null }),
  bytesIn: fc.integer({ min: 0, max: 5000 }),
  bytesOut: fc.integer({ min: 0, max: 5000 }),
}) as fc.Arbitrary<UsageEvent>;

describe('estimateTokensFromBytes', () => {
  it('is a non-negative integer, 0 for 0, monotone and near-subadditive', () => {
    expect(estimateTokensFromBytes(0)).toBe(0);
    fc.assert(
      fc.property(fc.nat(1_000_000), fc.nat(1_000_000), (a, b) => {
        const f = estimateTokensFromBytes;
        expect(Number.isInteger(f(a)) && f(a) >= 0).toBe(true);
        expect(f(a + b)).toBeGreaterThanOrEqual(f(a));
        expect(f(a + b)).toBeLessThanOrEqual(f(a) + f(b) + 1);
      }),
    );
  });
  it('usageCutoffMs subtracts whole days', () => {
    expect(usageCutoffMs(NOW, 90)).toBe(NOW - 90 * DAY);
  });
});

describe('summariseUsage', () => {
  const run = (events: UsageEvent[], days: 7 | 30 = 7) =>
    summariseUsage(events, { nowMs: NOW, timeZone: TZ, days });

  it('holds the window and sum invariants', () => {
    fc.assert(
      fc.property(fc.array(event, { maxLength: 60 }), fc.constantFrom(7, 30), (events, days) => {
        const s = run(events, days);
        const inWin = events.filter((e) => {
          const d = localIsoDate(e.atMs, TZ);
          return d >= s.from && d <= s.to;
        });
        const toolCalls = inWin.filter((e) => e.rpc === 'tools/call').length;
        expect(s.byDay).toHaveLength(days);
        expect(s.byDay.at(-1)?.date).toBe(s.to);
        expect(s.calls).toBe(toolCalls);
        expect(s.byDay.reduce((n, d) => n + d.calls, 0)).toBe(s.calls);
        expect(s.byTool.reduce((n, t) => n + t.calls, 0) + s.otherCalls).toBe(s.calls);
        expect(s.byTool.length).toBeLessThanOrEqual(8);
        expect(s.setup.requests).toBe(inWin.length - toolCalls);
        expect(s.estimated).toBe(true);
      }),
    );
  });

  it('does not change when the input is permuted', () => {
    fc.assert(
      fc.property(fc.array(event, { maxLength: 40 }), (events) => {
        const shuffled = [...events].reverse();
        expect(run(shuffled)).toEqual(run(events));
        const rotated = [...events.slice(3), ...events.slice(0, 3)];
        expect(run(rotated)).toEqual(run(events));
      }),
    );
  });

  it('gives zeros and consecutive empty days for no events', () => {
    const s = run([], 30);
    expect(s.calls).toBe(0);
    expect(s.byDay).toHaveLength(30);
    expect(s.byDay.every((d) => d.calls === 0 && d.tokens === 0)).toBe(true);
    expect(s.byTool).toEqual([]);
    expect(s.setup).toEqual({ requests: 0, tokens: 0 });
  });

  it('puts events on their Lisbon local date across a DST boundary', () => {
    // 2026-10-25 01:30 UTC is 01:30 WET (after fall back); 2026-10-24 23:30 UTC is 00:30 on the 25th.
    const now = Date.parse('2026-10-25T12:00:00Z');
    const at = Date.parse('2026-10-24T23:30:00Z');
    const e: UsageEvent = {
      atMs: at,
      rpc: 'tools/call',
      tool: 'context',
      action: null,
      bytesIn: 3,
      bytesOut: 6,
    };
    const s = summariseUsage([e], { nowMs: now, timeZone: TZ, days: 7 });
    expect(s.byDay.find((d) => d.date === '2026-10-25')?.calls).toBe(1);
    expect(s.byDay.find((d) => d.date === '2026-10-24')?.calls).toBe(0);
  });

  it('caps byTool at 8 rows, most calls first, the rest in otherCalls', () => {
    const events: UsageEvent[] = Array.from({ length: 10 }, (_, i) => ({
      atMs: NOW,
      rpc: 'tools/call' as const,
      tool: `t${String(i)}`,
      action: null,
      bytesIn: 3,
      bytesOut: 3,
    }));
    events.push({
      atMs: NOW,
      rpc: 'tools/call',
      tool: 't9',
      action: null,
      bytesIn: 3,
      bytesOut: 3,
    });
    const s = run(events);
    expect(s.byTool).toHaveLength(8);
    expect(s.byTool[0]).toMatchObject({ tool: 't9', calls: 2 });
    expect(s.otherCalls).toBe(2);
    expect(s.tokens).toEqual({ toClaude: 14, fromClaude: 14 });
  });
});
