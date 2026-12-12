---
id: 014a
slug: install-hint
milestone: M1
critical: false        # client-only PWA hint; no server, auth or person data
deps: [002b, 012c]
blocked_on: ""
---

# 014a — Install-to-home-screen step

## Goal
Help each member put Prato on the phone's home screen, so it opens like an app (standalone, the PWA experience the design assumes). The design was decided in `docs/specs/014-connector-guide.md` § "Decided for 014a" (ADR-065). This spec turns it into acceptance criteria.

## Acceptance criteria
- AC1 **Hoje card**: after onboarding (Criar casa or Aceitar convite), Hoje shows a one-time card titled "Instala o Prato no ecrã principal". It is not shown when the app is installed: `matchMedia('(display-mode: standalone)').matches` or `navigator.standalone === true`.
- AC2 **Dismiss**: "Agora não" hides the card and stores `localStorage['prato.installHint.dismissed'] = '1'` (device-level, no person data). The card does not show again on that device. If `localStorage` throws, the dismissal still works for the session.
- AC3 **Eu row**: Eu shows a permanent row "Instalar a app" while not installed and an install path exists (Chromium prompt or iOS). Dismissing the Hoje card does not hide it. It opens the same instructions or prompt.
- AC4 **Chromium**: a module-level `beforeinstallprompt` listener is registered in `main.tsx` before render. It calls `preventDefault()` and keeps the event. The card and row show an "Instalar" button that calls `prompt()`. The kept event is cleared after use. After `appinstalled` fires, the card and the row are hidden.
- AC5 **iOS** (iPhone/iPad, any browser from iOS 16.4): show the steps "Toca em Partilhar e depois em «Adicionar ao ecrã principal»" with no button.
- AC6 **Other browsers** with no prompt and not iOS: show neither the card nor the row.
- AC7 Every string lives in `apps/app/src/i18n/pt-PT.ts`. Targets are ≥ 44px, the layout works at 360px, axe is clean in light and dark, and the Design rules in `docs/design-system.md` are followed (neutral tone, a lucide icon, no colour-only meaning).
- AC8 The install state is a small hook/store (`useInstallHint`) with an injected `window`-like environment for tests. No new dependency.

## Test plan
- Unit tests for each branch: standalone, iOS, Chromium with a kept event, `appinstalled`, dismissed, `localStorage` throwing, and no-prompt browsers. Use a faked `matchMedia`, `navigator` and events.
- Component tests for the Hoje card and the Eu row.
- E2E on Chromium: the card is visible after onboarding (dispatch a synthetic `beforeinstallprompt`), dismiss persists across a reload, axe passes.

## Out of scope
Custom install analytics, re-showing the card later, and the desktop install UI beyond what the Eu row gives.

## Size
About 350 lines including tests.
