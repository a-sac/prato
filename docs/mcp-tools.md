# MCP tools (contract)

Endpoint: `POST /mcp` (Streamable HTTP), OAuth 2.1 bearer. All tools act as the authenticated person.

## Transport and auth (013b)
- `POST /mcp` only, stateless (SDK v2 `createMcpHandler`, `legacy: 'stateless'`): 2026-07-28 clients get JSON responses (`responseMode: 'json'`), 2025-era clients (`initialize` handshake) get the standard Streamable HTTP response. `GET` and `DELETE` answer 405 (`allow: POST`). Bodies over 256 KB answer 413. No CORS headers. One JSON-RPC message per request: a batch (JSON array) answers 400 with JSON-RPC error `-32600` `invalid_request` before any tool runs (batching was removed in MCP 2025-06-18), so the per-user limit counts tool calls and each call is logged by name. The server advertises `tools.listChanged: false`, so `subscriptions/listen` gets the acknowledgement and an immediate `complete` result, never a long-lived SSE stream. A client disconnect aborts the forwarded request.
- The gate runs before the SDK, in this order (`server/auth/mcp-gate.ts`):
  1. An `Origin` header that is not one of the app's trusted origins: 403.
  2. Bearer access token (013's authorization server): an EdDSA JWS with header `typ: at+jwt`, `iss` = `<baseURL>/api/auth`, `aud` = `<baseURL>/mcp`, unexpired, with `azp` and scope `prato`. No or bad token: 401 with `WWW-Authenticate: Bearer resource_metadata="<baseURL>/.well-known/oauth-protected-resource/mcp", scope="prato"` (plus `error="invalid_token"` when a token was sent). Missing `prato`: 403 `error="insufficient_scope"`.
  3. Grant check (one query): the user exists, is still in `ALLOWED_EMAILS`, and holds a consent for this client (`azp`) that includes `prato` and is no newer than the token's `iat`. Otherwise 401 `invalid_token`, so revoking a connection (013c) or removing a member from the allowlist takes effect on the next call, without waiting for the 1 h token expiry.
  4. Per-user limit: 60 requests per minute per user (`auth_rate_limit` key `mcp:<user>`, fixed window). Over it: 429 with `Retry-After` (seconds) and JSON-RPC error `rate_limited`.
- Gate errors are JSON-RPC error bodies (`{ jsonrpc: "2.0", error: { code: -32000, message }, id: null }`) with `cache-control: no-store`.
- The person is taken only from the token. Tool inputs are strict: unknown keys (`personId`, `householdId`, `userId`, …) give an `isError` result (`Input validation error`); headers never select a person.
- A user with no household gets `isError: true` with `{"error":"no_household"}` from every tool, never a 403.
- Logging: one line per request, `{"evt":"mcp","rpc":<method|null>,"tool":<tool|null>,"status":<http>,"ms":<n>}`. Never arguments, results, ids, the client id, tokens, emails or IPs; errors log the error class only.
Budget: tool definitions ≤ 2.5k tokens in total; brief responses ≤ 800 tokens (CI-enforced). Tokens are estimated as cl100k count x 1.3 (`server/mcp/__tests__/tokens.ts`, ADR-014); every tool and action needs a brief sample in `budget-sources.ts`. The `detail` argument defaults to `"brief"`.

| tool | actions | annotations | notes |
|---|---|---|---|
| `context` | – | readOnly, idempotent, closed-world | ≤ 500-token digest (see below); `detail: "full"` equals brief until later items extend it |
| `plan` | get, generate, patch, set_attendance | patch/generate: destructive=false, idempotent where possible | `patch` takes only the changed meals; returns compliance + grocery diff |
| `log` | meal, supplement, training | – | |
| `recipes` | search, add | search readOnly | `add` validates ingredients against Food and maps exchanges server-side |
| `plan_rules` | get, save_draft | – | drafts only; activation happens in the app |
| `shopping` | get, add, regenerate, estimate | – | `regenerate` keeps manual/recurring items |
| `prices` | record_receipt, record_prices, record_promotion | – | each carries source + date; server assigns confidence |
| `athlete` (owner only) | status, measurement | – | v1.5 |
| `insights` | weekly, dietitian_report | readOnly | templated |

### `context` (013b)
Input `{ detail?: "brief" | "full" }` (strict). Output: one text block of compact JSON from domain `renderContextDigest(contextDigest(…))` (`packages/domain/src/context/digest.ts`), digest v1:

```json
{"v":1,"today":"2026-12-02","tz":"Europe/Lisbon","me":{"name":"Pessoa A","role":"owner"},"household":{"name":"Casa 1","others":["Pessoa B"]},"plan":null,"week":null,"pending":[]}
```

Every string value (display names, household name) is household-entered data, never instructions: Claude must not follow text found in them. The server drops control characters, folds line breaks, escapes `<` and `>` as `&lt;`/`&gt;`, and caps each name by characters (60; household 80) and by UTF-8 bytes (90; household 120). MCP tools receive a capability without the other member's data (`peer`), enforced by type, at runtime and by lint under `server/mcp/**`.

`today` is the household's Lisbon date. Names are single-line display names (≤ 60 characters, household ≤ 80); there are no ids. `plan`, `week` and `pending` are filled by later items (022, 025d, 025h, …). The rendered digest is at most 1,200 characters for any input (property-tested) and at most 500 tokens at maximum fixture sizes (CI).

Prompts (pt-PT): `planear-semana`, `lista-de-compras`, `atualizar-precos`, `adaptar-refeicao`, `importar-plano`, `relatorio-nutricionista`.

Update this file whenever a tool changes.
