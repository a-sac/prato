---
id: 014
slug: connector-guide
milestone: M1
critical: false        # UI over 013c's reviewed API; no auth logic, schema or scoping change (see Risks)
deps: [013a, 013b, 013c, 002b]
blocked_on: ""
---

# 014 — Ligar ao Claude: connector guide and "Desligar"

## Goal
Each member can connect their own Claude to Prato without help, and can see and cut that access from the app. Eu → "Ligar ao Claude" shows the connector URL with a copy button, the claude.ai steps, a privacy note, and the person's own connections with "Desligar" (013c). The flow removes the need to find the URL in docs and the only way to revoke access (DR-1). 013a's consent footnote already points here. **Split**: the install-to-home-screen step is now **014a** (designed below), because the whole item exceeds ~600 lines. Decisions: ADR-065.

## Acceptance criteria
- [ ] AC1 Entry. Given a signed-in member with a household, when they open Eu, then a second row "Ligar ao Claude" (44 px link, decorative icon `aria-hidden`) goes to `/eu/claude`. The screen has the `h1` "Ligar ao Claude", `document.title` "Ligar ao Claude · Prato", focus on the `h1` after navigation, a 44 px back link "Eu", and the Eu tab stays `aria-current="page"`.
- [ ] AC2 URL. Given the screen at origin `O`, then the URL shown is exactly `O + "/mcp"`, with no request and also offline. The URL wraps and is never truncated (DR-11). When "Copiar endereço" is tapped, then the clipboard gets the URL and a status says "Endereço copiado.". If the clipboard is missing or rejects, the URL text is selected and a warning says "Não foi possível copiar. Seleciona o endereço e copia-o.".
- [ ] AC3 Steps. There is an `<ol>` of exactly 4 steps (copy below). Step 1 links to `https://claude.ai/customize/connectors` with `target="_blank"` and `rel="noopener noreferrer"`. There is a Free-plan note, and the intro says Claude is optional.
- [ ] AC4 Privacy note. The screen states that this Claude sees your own data and the household's, and of the other person's diet and health data only what they share with you in Eu → Casa (true per 013b/012f).
- [ ] AC5 List. Given `GET /api/me/claude` returns connections, then each is a list item with a label chosen **only** from `client`: `claude` → "Claude (claude.ai)", `claudeLocal` → "Claude Code (no teu computador)", anything else → "Aplicação não verificada" plus the hint "Não é o Claude. Se não reconheces esta ligação, desliga-a." It also shows "Ligado em {date}" (pt-PT long date, Europe/Lisbon; omitted if unparsable). `clientHost` and `clientName` are never rendered: the parser drops them. Test: an `unverified` row with `clientName: "Claude"` and `clientHost: "claude.ai"` shows neither string.
- [ ] AC6 Desligar one. When "Desligar" is tapped on a row, then with **no dialog** `DELETE /api/me/claude/:id` is sent. The button reads "A desligar…" and every revoke button is `aria-disabled` (one request at a time). On 204 **or** 404 (already gone), the list is refetched, a success status says "Desligado. Esse Claude deixou de ter acesso ao Prato. Para voltar a ligar, segue os passos acima.", and focus moves to the list's `h2`.
- [ ] AC7 Desligar todos. Given ≥ 2 connections, then "Desligar todos" appears below the list (≥ 8 px from the rows). Tapping it sends `DELETE /api/me/claude` with no dialog, then the status "Todas as ligações foram desligadas. Para voltar a ligar, segue os passos acima." shows, the empty state follows, and focus goes to the `h2`. With 0 or 1 connection the button is absent.
- [ ] AC8 Empty. Given no connections, then the section shows "Ainda não ligaste nenhum Claude" / "Quando ligares, a ligação aparece aqui e podes desligá-la quando quiseres." (DR-36: the steps above are the filling action).
- [ ] AC9 Loading. The guide (AC2–AC4) renders immediately. Only the list section shows a skeleton, after 300 ms (DR-35).
- [ ] AC10 Errors and offline.
  - A failed list load shows a danger notice "Não foi possível mostrar as tuas ligações. Tenta outra vez." with a 44 px "Tentar outra vez" in the section. The guide stays usable.
  - A failed revoke (network, 5xx, malformed) shows a danger notice "Não foi possível desligar. Tenta outra vez.", keeps the row and re-enables the buttons.
  - Offline: a revoke tap sends nothing and shows the warning "Sem ligação. Liga-te à internet para desligar.". A cold load shows the warning "Sem ligação à internet. As tuas ligações aparecem quando voltares a estar online." and refetches on reconnect.
  - A 401 from either call invalidates `me`, so 011b's session watch takes the person to Entrar. Server text is never rendered.
- [ ] Privacy:
  - The screen reads only `me` and `GET /api/me/claude`. Requests carry no person or user id (the DELETE path holds only the opaque consent id).
  - The query key `['claude', 'connections']` is not `me`, so the session watch drops it on any identity change. A unit test switches identity and asserts the cache is gone.
  - E2E: A connects (DCR flow), and B in the same household opens `/eu/claude` and sees the empty state. A's row never appears for B.
- [ ] pt-PT copy / a11y: every string is in `pt-PT.ts` under `screens.claude.*` (i18n lint green), informal tu, sentence case, neutral wording. Each "Desligar" has the unique accessible name "Desligar {label}, ligado em {date}", which starts with the visible text (WCAG 2.5.3). Status and danger messages use persistent live regions (DR-21). Targets are 44 px. At 360 px and 200 % text there is no horizontal scroll. axe is clean in light and dark.
- [ ] Token budget: N/A (no MCP change). `token-budget.test.ts` is untouched and green.

## Design
- **Domain (pure)**: none. This is UI-only, with no nutrition or scoring logic.
- **API / MCP**: no change. The screen consumes 013c as is: `GET /api/me/claude` → `{ connections: [{ id, client, clientHost, clientName, since }] }` and `DELETE /api/me/claude[/:id]` (204, 404 for unknown).
- **DB**: none.
- **UI**:
  - `src/claude/api.ts`: `ClaudeApi { list(): Promise<Connection[]>; revoke(id?: string): Promise<RevokeResult> }`, where `Connection = { id, client: 'claude' | 'claudeLocal' | 'unverified', since }`.
    - The parser is strict and fails closed: a malformed body throws, and an unknown `client` maps to `unverified`.
    - Errors are `{ status, code } | 'network'` (012e pattern).
    - It is wired into `RouterContext` as `claude` (default `createClaudeApi()`), like `household`, so tests pass a fake (`src/test/fake-claude.ts`).
    - `src/claude/query.ts`: `connectionsQuery(api)`, key `['claude', 'connections']`, `networkMode: 'always'` (as in `householdQuery`).
  - `src/screens/LigarClaude.tsx` (route `tab('/eu/claude', LigarClaude)`), in this order:
    1. intro
    2. `h2` "Endereço do conector": the URL in a bordered `<code>` (break-all) and a "Copiar endereço" button
    3. `h2` "Como ligar": the steps and the Free-plan note
    4. the privacy note (info `Notice`)
    5. `h2` "As tuas ligações" (`tabIndex=-1`): the list, `ConnectionList.tsx`
    - URL helper: `connectorUrl(origin) = new URL('/mcp', origin).href`.
  - Reuse:
    - Move `BackToEu` from `Casa.tsx` to `src/shell/BackToEu.tsx`.
    - Extract `writeClipboard(text): Promise<boolean>` to `src/lib/clipboard.ts`, used by InvitePanel and here.
    - Use `Notice` and `DelayedLoadingState` as they are. No new React Aria component.
  - **No confirmation dialog** (ADR-065): disconnecting is reversible by reconnecting, so DR-31 does not apply. "Desfazer" (DR-30) is impossible because revocation deletes tokens by design (ADR-061 013c). The success status therefore points to the steps. "Desligar todos" only appears with ≥ 2 rows, so a lone connection has one obvious action.
  - **Steps copy** (claude.ai labels kept in English in «», as claude.ai shows them):
    - Intro: "Liga o teu Claude ao Prato para planear e registar refeições a conversar. É opcional: tudo funciona na app sem o Claude."
    - Where: "Faz isto no claude.ai, no navegador do computador ou do telemóvel. Depois, o Prato também aparece na app do Claude."
    1. "Abre os conectores no claude.ai: «Customize» → «Connectors»." with the link "Abrir os conectores".
    2. "Toca em «Add custom connector». Em «Name» escreve Prato, em «URL» cola o endereço acima e toca em «Add»."
    3. "Toca em «Connect» no Prato. Se o Prato pedir, entra com a tua conta."
    4. "No ecrã «Dar acesso ao Prato?», confirma que aparece o teu nome e toca em «Permitir»."
    - Free plan: "No plano gratuito do Claude só podes ter um conector personalizado."
    - Privacy: "O teu Claude vê os teus dados e os da casa, como as refeições e a lista de compras. Dos dados de dieta e saúde da outra pessoa, só vê o que ela partilhar contigo em Eu → Casa."
  - Eu gets the second row ("Ligar ao Claude", lucide `Plug`) under Casa.
- **Size**: about 520 changed lines (screen and list ~200, api and query ~80, catalog ~45, router/Eu/refactors ~40, unit tests ~170, e2e ~70, docs ~25).

### Decided for 014a (install-to-home-screen step; not critical; deps 002b, 012c)
- **Hoje card**: after onboarding (Criar casa or Aceitar convite), Hoje shows a one-time card "Instala o Prato no ecrã principal". It is hidden when installed (`matchMedia('(display-mode: standalone)')` or `navigator.standalone`) and dismissible with "Agora não". The dismissal sits in `localStorage` `prato.installHint.dismissed` (device-level, no person data).
- **Eu row**: Eu also gets a permanent row "Instalar a app" while not installed.
- **Chromium**: a module-level `beforeinstallprompt` listener is registered in `main.tsx` before render. The "Instalar" button calls `prompt()`. Once `appinstalled` fires, the card and the row are hidden.
- **iOS** (Safari, and other iOS browsers from 16.4): the steps are "Toca em Partilhar e depois em «Adicionar ao ecrã principal»", with no button. On other browsers without a prompt, nothing is shown.
- **Tests**: unit tests for each branch with a faked `matchMedia` and event; an e2e on Chromium for card visibility and dismiss; axe.

## Test plan
- **Property tests**: none. There is no domain logic: `connectorUrl` and the label mapping are total functions with exhaustive unit cases.
- **Unit and component** (Vitest + Testing Library, fake `ClaudeApi`):
  - Parser: strict keys, an unknown `client` maps to `unverified`, malformed bodies throw, and `clientHost`/`clientName` are dropped.
  - Screen: AC1–AC10, including the copy success and fallback, a single in-flight revoke, 404 treated as gone, focus after a revoke, "Desligar todos" visibility at 0, 1 and 2 rows, offline (`onlineManager`), and the 401 → `me` invalidation.
  - Identity switch clears `['claude', 'connections']`.
  - `connectorUrl` with and without a trailing slash, and on a non-default port.
- **Contract tests**: none new; 013c's `claude.contract.test.ts` already pins the API. The `RouterContext` fake is checked against the 013c response shape through a shared synthetic fixture.
- **E2E** (`e2e/ligar-claude.spec.ts`, synthetic API, local only like 013a):
  - Move `registerClient` and `authorizePath` from `autorizar.spec.ts` to `e2e/oauth.ts`.
  - A runs the DCR authorize and Permitir flow, opens Eu → Ligar ao Claude, sees the URL = `<baseURL>/mcp` and an "Aplicação não verificada" row, taps Desligar, and sees the status and the empty state.
  - B (same household) sees the empty state.
  - axe in light and dark at 360 px, plus a keyboard-only pass.

## Out of scope
- 014a (above), editing or renaming connections, usage stats per connection (015), and Team/Enterprise org connectors.
- Detecting the deploy environment. A preview shows its own URL, which claude.ai cannot reach (RUNBOOK). Only the owner uses previews.

## Risks / notes
- **`critical: false`**: the screen only calls 013c's revoke on the caller's own consents. 013c (critical, reviewed) owns the scoping, the 404 for other users' ids, the token deletion and its privacy tests. 014 adds no auth logic, OAuth flow, schema, scoping or person-data read. The worst UI bug is revoking one's own connection, which is reversible. A mislabelled row is prevented by AC5's client-only labels, which are tested.
- **URL correctness**: production trusts only its own origin (`auth/config.ts`), so a working signed-in session always runs at `baseURL`, and `<origin>/mcp` equals the token `aud`.
- **Vendor drift**: claude.ai menu names and `/customize/connectors` may change, and translated claude.ai UIs may show other labels. The fix is copy-only. The mobile app's own add-connector path is unconfirmed, so the steps say to use the claude.ai website in a browser.
- **Sources**: Claude custom connectors (https://support.claude.com/en/articles/11175166), the Free plan's one custom connector (same article).
