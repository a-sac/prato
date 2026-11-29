# MCP tools (contract)

Endpoint: `POST /mcp` (Streamable HTTP), OAuth 2.1 bearer. All tools act as the authenticated person.
Budget: tool definitions ≤ 2.5k tokens in total; brief responses ≤ 800 tokens (CI-enforced). Tokens are estimated as cl100k count x 1.3 (`server/mcp/__tests__/tokens.ts`, ADR-014); every tool and action needs a brief sample in `budget-sources.ts`. The `detail` argument defaults to `"brief"`.

| tool | actions | annotations | notes |
|---|---|---|---|
| `context` | – | readOnly | ≤ 500-token digest: today, week summary, active rules summary, pending items |
| `plan` | get, generate, patch, set_attendance | patch/generate: destructive=false, idempotent where possible | `patch` takes only the changed meals; returns compliance + grocery diff |
| `log` | meal, supplement, training | – | |
| `recipes` | search, add | search readOnly | `add` validates ingredients against Food and maps exchanges server-side |
| `plan_rules` | get, save_draft | – | drafts only; activation happens in the app |
| `shopping` | get, add, regenerate, estimate | – | `regenerate` keeps manual/recurring items |
| `prices` | record_receipt, record_prices, record_promotion | – | each carries source + date; server assigns confidence |
| `athlete` (owner only) | status, measurement | – | v1.5 |
| `insights` | weekly, dietitian_report | readOnly | templated |

Prompts (pt-PT): `planear-semana`, `lista-de-compras`, `atualizar-precos`, `adaptar-refeicao`, `importar-plano`, `relatorio-nutricionista`.

Update this file whenever a tool changes.
