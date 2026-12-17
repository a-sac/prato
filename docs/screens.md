# Screens (mobile-first)

The bottom nav has **Hoje · Semana · Compras · Eu**. **Despensa** is added in v1.5.

- **Onboarding**: account → household / invite partner → install to home screen → import plan (via Claude) + diff review → repertoire quick-add → household context (lunch pattern, who cooks, equipment) → training days (owner).
- **Entrar** (`/entrar`, public, no bottom nav): app name header, email and palavra-passe (show/hide toggle), "Entrar", and a static "forgot" line (no reset flow, ADR-019). Signed-out visits to any tab land here with `next`, and a successful sign-in returns there. Already signed in → straight to `next` or Hoje. A "Criar conta" link keeps the query string.
- **Criar conta** (`/criar-conta`, public, no bottom nav, 011d): nome, email and palavra-passe (`new-password`, `passwordrules`, hint "Pelo menos 12 caracteres.", show/hide toggle), "Criar conta", and an "Entrar" link that keeps the query string. A taken or non-allowlisted email shows one neutral message. Success clears the client cache and continues like Entrar.
- **Hoje**: today's meals per slot with one-tap log (Comi ✓ / Troquei / Saltei / Comi fora); personal portions; workout card and fuel tip (owner, v1.5); compliance ring (owner); daily card (v1.5).
- **Semana**:
  - 7-day grid with lunch and dinner shared, and breakfast/snacks per person
  - attendance chips (casa / fora / marmita), batch and leftover links
  - guests (036): a household-visible chip "Convidados: 2 adultos e 1 criança · nota" on the meal, and a "Convidados" button (shared meals and your own solo meals) opening a sheet with adults, children, each adult's portion and a note; "Desfazer" after saving
  - badges: novo, adaptado, promo, rápido
  - "Gerar semana" and swap sheet
- **Refeição / Receita**: ingredients for N people, portions per person, "porque encaixa no plano" (owner), steps + cook mode (large text, screen awake), Bimby variant.
- **Compras**:
  - items grouped by aisle, with origin badges (refeição / manual / recorrente / sugerido)
  - quick-add bar
  - store selector, per-store totals, split suggestion, budget bar
  - offline banner
- **Eu**: **Conta** (011d: "Sessão iniciada como {nome}", own email, a neutral "Terminar sessão" button with no confirmation; sign-out clears the client cache and lands on Entrar, and a failure keeps you signed in with an alert), plan (versions, editor, diff), supplements, goals, household, connector guide "Ligar ao Claude", Claude usage, notifications, export/delete, settings.

Every screen has loading, empty, error and offline states.

## Mock
First mock (Hoje, Semana, Compras, Receita), private to the owner: https://claude.ai/code/artifact/d7418eee-3067-4e5e-b186-11718c923c69. If the owner hasn't commented, it is the default direction. See `docs/reference-patterns.md` for the onboarding patterns to adopt.
