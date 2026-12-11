---
id: 015
slug: mcp-usage
milestone: M1
critical: true         # 015b only: a new person-owned table written from the OAuth-derived MCP scope, plus a new own-only read route. A misattributed row or a peer read path would show one member's Claude activity to the other (privacy boundary, CLAUDE.md rule 4). The migration is create-only. 015a is not critical (pure domain, test-only code and a name registry; no auth, storage or scoping change)
deps: [013b]
blocked_on: ""
---

# 015 — MCP token budget (live) and per-person MCP usage

## Goal
Each member should be able to see how much of their own Claude allowance Prato uses (065, "Uso do Claude"), so the app-first promise (PRD principle 4, scenario 9) can be checked, not just assumed. The CI budget test is already live: 013b runs it against the real `/mcp` route with max-size fixtures, and 022b extends it. What is missing is a record of real use. This item records one content-free row per MCP request (tool, action, byte sizes, time) for the calling person. It also adds a pure estimator and summary, and an own-only read API, so that 065 can be UI only.

**Split** (about 950 changed lines in total; generated Drizzle meta files are not counted):
- **015a** (not critical, about 370 lines): the domain estimator and summary, the `TOOL_ACTIONS` registry with a drift test, and the calibration test.
- **015b** (critical, about 580 lines; deps 015a): the `mcp_usage` table, recording in the `/mcp` route, `GET /api/me/mcp-usage`, and privacy and contract tests.

The caller records the split in `docs/backlog.md`.

## Acceptance criteria
### 015a
- [ ] AC1: Given the live `tools/list`, when the budget test runs, then the tool names equal the keys of `TOOL_ACTIONS` (in `server/mcp/server.ts`). Each tool's `action` enum must equal its registered list, or the list is empty when the tool has no `action`. `TOOL_NAMES` is derived from `TOOL_ACTIONS`, never maintained separately. The same holds for `PROMPT_NAMES` against `prompts/list`.
- [ ] AC2: Given any byte count `n ≥ 0`, when `estimateTokensFromBytes(n)` is called, then it returns a non-negative integer. It returns 0 for 0, never decreases as `n` grows, and satisfies `f(a+b) ≤ f(a)+f(b)+1`.
- [ ] AC3: Calibration. For every brief sample whose label does not contain `worst-case`, and for the full tool-definitions JSON, the byte estimate of the UTF-8 length is between 0.8× and 1.5× the CI estimate (`estimateTokens`, cl100k × 1.3, ADR-014). `USAGE_BYTES_PER_TOKEN` starts at 3; the test fixes the value.
- [ ] AC4: Given events and `{ nowMs, timeZone, days: 7 | 30 }`, when `summariseUsage` runs, then:
  - only events whose local date (`localIsoDate`) falls in the last `days` days, ending today, are counted;
  - `byDay` has exactly `days` consecutive dates ending today;
  - Σ `byDay.calls` = `calls` = the number of `tools/call` events in the window;
  - Σ `byTool.calls` + `otherCalls` = `calls`;
  - `setup` counts every other recorded RPC;
  - the result does not change when the input is permuted.
- [ ] AC5: Every estimate in the summary carries `estimated: true`, so 065 shows "≈" (safety: estimates show their uncertainty). The summary has no score and no target.
- [ ] Token budget: no tool definition or response changes. The existing budget tests stay green.

### 015b
- [ ] AC6: Given member A with a household and a valid token, when A sends `tools/call` `plan_rules` `{action:"get"}`, then exactly one `mcp_usage` row is written with:
  - A's `person_id`;
  - `rpc = 'tools/call'`, `tool = 'plan_rules'`, `action = 'get'`;
  - `bytes_in` = the UTF-8 length of the request body;
  - `bytes_out` = the length of the response body as sent;
  - `status`, and `at` taken from the injected clock.
- [ ] AC7: The recorded RPCs are `initialize`, `server/discover`, `tools/list`, `tools/call`, `prompts/list` and `prompts/get`. `ping`, notifications, `subscriptions/listen`, `other` and batches are not recorded. Requests the gate rejects (403/401/429/503) and requests from users without a household are not recorded either.
- [ ] AC8: Content-free fields:
  - `tool` is an allowlisted tool name, or the prompt name for `prompts/get`; anything else is stored as `'unknown'`;
  - `action` is a value from that tool's registered enum, `'other'` for any other string, or null when absent.

  A test sends arguments and a prompt name that hold a unique marker string, then dumps every `mcp_usage` column as text: the marker never appears. The table has no column for arguments, results, ids, the client id, the token, an IP or an email.
- [ ] AC9: Failure isolation. Given a usage insert that throws, when a tool is called, then the MCP response is byte-identical to the one without recording, and only `errorLogLine` (the error class or SQLSTATE) is printed.
- [ ] AC10: Retention. Recording a `tools/list` also deletes the caller's own rows older than 90 days (`USAGE_RETENTION_DAYS`), and so does `GET /api/me/mcp-usage`. Rows of the other member are never touched (test: B's old rows survive A's prune).
- [ ] AC11: `GET /api/me/mcp-usage?days=7|30` (default 7) is behind `requireSession` + `requireScope` and returns `summariseUsage` over the caller's own rows. Any other `days` value answers 400 `{ code: 'INVALID_QUERY' }`. The response has `cache-control: no-store` and contains no person or row ids.
- [ ] Privacy: these tests live in `mcp-privacy.test.ts` and `mcp-usage.contract.test.ts`.
  - After A and B each make calls, A's GET shows only A's calls, and B's shows only B's.
  - `sdb.peer.select('mcp_usage')` throws `ScopeViolation` `invalid_query`, because `PEER_CATEGORY.mcp_usage = 'self'` regardless of sharing prefs.
  - The row's `person_id` comes only from the gate's `sdb()`, never from a header, argument or query value.
  - A query string that names `personId` is ignored, because the summary is built from `sdb.own` only.
- [ ] pt-PT / a11y: no UI and no user-facing copy here. The API returns codes and numbers only; 065 adds the strings.
- [ ] Token budget: tool definitions and responses are unchanged, so the cost is 0 tokens. The budget suite still runs through the real route, now with recording on.

## Design
- **Domain (pure)**, in `packages/domain/src/mcp-usage/` (`estimate.ts`, `summary.ts`, `index.ts`), exported from `index.ts`:
  - `USAGE_BYTES_PER_TOKEN = 3`
  - `estimateTokensFromBytes(bytes)`, computed as `Math.ceil(bytes / USAGE_BYTES_PER_TOKEN)`
  - `USAGE_RETENTION_DAYS = 90`
  - `usageCutoffMs(nowMs, days)`
  - `type UsageRpc` (the 6 recorded methods)
  - `type UsageEvent = { atMs, rpc, tool: string | null, action: string | null, bytesIn, bytesOut }`
  - `summariseUsage(events, { nowMs, timeZone, days })`. It returns `{ days, from, to, estimated: true, calls, tokens: { toClaude, fromClaude }, byTool: [{ tool, action, calls, tokens }], otherCalls, setup: { requests, tokens }, byDay: [{ date, calls, tokens }] }`.
    - `toClaude` is estimated from `bytesOut` and `fromClaude` from `bytesIn`.
    - `byTool` is sorted by calls descending, then by label, and capped at 8 rows; the rest go into `otherCalls`.
  - The summary stores bytes and estimates at read time, so a recalibration (ADR-014) needs no data rewrite.
- **Server, 015a**: `TOOL_ACTIONS: Readonly<Record<string, readonly string[]>>` (`context: []`, `plan_rules: ['get','save_draft']`) and `PROMPT_NAMES` (`['importar-plano']`), in `server/mcp/server.ts`. Tools that later items add register their actions there, and the AC1 drift test enforces it.
- **Server, 015b**:
  - `logFields` in `routes.ts` returns `action` too. It is classified against `TOOL_ACTIONS` from `params.arguments.action`, and the classifier only reads `typeof` checks and enum membership.
  - The route buffers the SDK response (`arrayBuffer`), measures it and sends the same bytes.
  - It then calls `recordUsage(verdict.sdb, entry, clock)` (new `server/mcp/usage.ts`) and awaits it, with errors caught.
  - `recordUsage` resolves the memoised `sdb()`; null means no household, so nothing is recorded. It then calls `sdb.own.insert('mcp_usage', …)`, so `person_id` is forced by `scopedDb`, and prunes on `tools/list`.
  - No user id, token or `Db` enters `server/mcp/**`, and the existing lint still holds.
  - The stdout log line is unchanged.
- **API, 015b**: new `server/routes/mcp-usage.ts`, mounted at `/api/me/mcp-usage` in `app.ts` with the supplements pattern (`requireScope`, `c.var.sdb.own`). It reads the caller's rows of the last 30 days through `sdb.own.select` and prunes rows older than 90 days. The household zone and the clock are injected.
- **DB, 015b**: migration `0012_mcp_usage.sql`, create-only. Table `mcp_usage`:
  - `id uuid pk`
  - `person_id uuid NOT NULL` → person `ON DELETE CASCADE` (`mcp_usage_person_id_fkey`)
  - `at timestamptz NOT NULL`
  - `rpc text NOT NULL`, with a CHECK on the 6 methods
  - `tool text NULL`, CHECK `length ≤ 40`
  - `action text NULL`, CHECK `length ≤ 40`
  - `bytes_in int NOT NULL`, `bytes_out int NOT NULL`, both CHECK `≥ 0`
  - `status smallint NOT NULL`
  - index `(person_id, at)`

  Tool and action values get no CHECK enum, so that new tools need no migration; the allowlist is enforced in code and tests. Registry entries: `TABLE_SCOPE.mcp_usage = 'person'` and `PEER_CATEGORY.mcp_usage = 'self'`. 066's export/delete must include the table.
- **UI**: none (065).

## Test plan
- **Property tests** (fast-check, domain): AC2 for the estimator. For the summary: AC4's invariants (window membership, the sums, dense `byDay`, permutation invariance, cap plus `otherCalls`). Also: events at a Lisbon DST boundary land on their local date, and an empty input gives zeros with `days` empty days.
- **Contract tests**:
  - 015a: the drift and calibration tests in `token-budget.test.ts`.
  - 015b: `mcp-usage.contract.test.ts` covers AC6–AC10, and `routes/mcp-usage.contract.test.ts` covers AC11 (400 on a bad `days`, 401 without a session, `no-store`, the shape).
  - `schema.test.ts` and `scope.test.ts` pick up the new table (person scope, FK cascade). The migration-safety job passes, being create-only.
- **Privacy tests**: the AC "Privacy" items, with A and B from `seedMcpWorld`, plus the P7 row arbitraries extended to `mcp_usage`.
- **E2E**: none (no UI); 065 adds the card journey.

## Out of scope
- The "Uso do Claude" card, its tips and copy (065).
- Usage per connection or client (the client id is never stored).
- Real token counts from Anthropic (Prato cannot see them).
- Showing one member's usage to the other.
- Alerts and limits based on usage.
- The `detail` level per call.

## Risks / notes
- Latency: each recorded request adds one insert, plus the scope query when no tool already resolved it. That is at most 2 short queries, within the 60/min/user limit, and `waitUntil` is avoided (no new dependency).
- The byte estimate undercounts astral and CJK scripts. Calibration excludes the `worst-case` samples on purpose, and the summary is always marked estimated.
- Rows record behaviour (when someone uses Claude). They are kept `self`, never under a sharing switch.

## Owner questions (loop defaults, none blocking)
- Q1: Keep usage rows for 90 days (default), then delete them.
- Q2: Usage is visible only to its owner, with no sharing switch (default), not even to the household owner.
- Q3: Count the setup traffic (`tools/list`, `initialize`, prompts) separately as "preparação" (default), not inside the per-tool numbers.
- Q4: Record nothing for a member who has no household yet (default).

## Decision record
ADR-089 in `docs/decisions.md`.
