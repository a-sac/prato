---
id: 015c
slug: strip-schema
milestone: M1
critical: false        # tool-definition serialisation only; no auth, scope, data or storage change
deps: [015a]
blocked_on: ""
---

# 015c — Strip `$schema` from MCP tool definitions

## Goal
Free about 180 tokens of the 2.5k tool-definition budget (CLAUDE.md rule 3) before 043 and 035 add or grow tools. The MCP SDK adds a `"$schema"` line to every tool's `inputSchema` in `tools/list`, which costs about 23 tokens per tool and carries no information. A missing `$schema` means the same JSON Schema 2020-12 dialect (ADR-119 token projection).

## Scope
- In `tools/list` responses served at `/mcp`, no tool's `inputSchema` (or `outputSchema`, if any) contains a top-level `$schema` key. Everything else in each definition stays byte-identical.
- Do it in one place (where the server builds or serialises tool definitions), not per tool, so new tools inherit it.
- `token-budget.test.ts` measures the real `tools/list` output, so the saving shows up there. Record the before and after totals in the PR body and in `docs/progress.md`.

## Acceptance criteria
1. A contract test calls `tools/list` through the real MCP handler and asserts that no tool definition has a `$schema` key at any level of `inputSchema`/`outputSchema`.
2. A test asserts every other field of every tool definition is unchanged compared with the pre-strip definition (the same objects with only `$schema` removed).
3. `tools/call` still validates arguments exactly as before (existing MCP contract tests stay green, plus one test sending an invalid argument to one tool and getting the same error as before).
4. The token-budget test is green and its measured total drops. The cap stays at 2.5k.
5. `docs/mcp-tools.md` notes the measured total.

## Out of scope
Changing tool descriptions, actions or the 2.5k cap.

## Decision record
Loop default under ADR-119 (the token projection there proposed this item). No new ADR.
