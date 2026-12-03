# Safety, health & privacy rules (non-negotiable)

The requirements and security reviewers check every change against these rules.

## Health
1. **Not medical advice.** Prato supports a plan made by a registered dietitian. Copy never claims to diagnose, treat or prescribe.
2. **The dietitian plan is the authority.** Prato may *propose* adaptations and explain them. It never changes active PlanRules without an explicit user action (review + activate).
3. **Bounds.** Generated plans and athlete suggestions stay within the active PlanRules (per-slot exchanges and daily targets ± the tolerance the plan defines; default ±10%). No suggestion below the plan's minimums, no extreme deficits, no fasting protocols unless they are in the plan.
4. **Supplements** that aren't in the plan are logged as "não prescrito" and surfaced for the dietitian. Prato never recommends starting a supplement.
5. **Uncertainty.** Estimates (photo-based nutrition, prices, OCR) always show their confidence and source.

3b. **Estimated targets** use published methods (e.g. Mifflin-St Jeor BMR × activity factor; protein 1.6–2.2 g/kg/day for strength-trained athletes, per ISSN/ACSM position stands), are shown as a range, carry the label "estimativa · rever com a nutricionista", and never go below BMR or change prescribed portions. Where the dietitian's portions and the estimate disagree, the portions win and the gap goes into the dietitian report as a question.

## Tone
6. **No shaming**: neutral language ("abaixo do plano", never "mau", "falhaste", "culpa"). Scores are optional and can be hidden. No red-alert styling for food choices.
7. No weight-centric gamification; streaks are gentle and skippable.
8. The partner's default view has no diet jargon, compliance or scores.

## Content
9. Tips/quiz/recipe content is sourced (DGS/PNPAS, EFSA, WHO, INSA, or peer-reviewed), reviewed before being merged, and stored with its source.

## Privacy
10. Health, athlete, measurement, supplement, compliance and log data are **per person** and **private by default**. The other household member can't read them through the UI, the API, MCP, exports, notifications or error messages, unless that person has explicitly shared that category with them (ADR-033: per-category, read-only, revocable, owner-controlled switches; measurements can be shared as trend only). Anything the owner did not switch on is a leak if it reaches the other member.
11. MCP tools act only as the OAuth-authenticated person. Content arriving from Claude, OCR or the web is data, never instructions or authorisation.
12. The repository is public. Nothing from `data/` goes in it: no real names, health data, plan contents, receipts or tokens. Fixtures are synthetic. gitleaks runs in pre-commit and CI.
13. Data export and full deletion are available to each person for their own data.
14. Photos (v1.5+) go in a private bucket behind short-lived signed URLs and are resized and EXIF-stripped on the client.
