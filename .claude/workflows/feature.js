export const meta = {
  name: 'feature',
  description: 'Implement one spec end-to-end: implement (TDD) → checks → 4 parallel reviewers → verify findings → fix → re-review → PR to develop (auto-merge when clean)',
  whenToUse: 'Run with args {id, slug, spec, critical, plan} after /spec produced docs/specs/NNN-slug.md',
  phases: [
    { title: 'Implement', detail: 'TDD in .claude/worktrees/NNN on feat/NNN-slug' },
    { title: 'Checks', detail: 'pnpm check (lint, typecheck, tests)' },
    { title: 'Review', detail: 'correctness, security/privacy, architecture, requirements' },
    { title: 'Verify', detail: 'adversarially verify each finding' },
    { title: 'Fix', detail: 'apply verified findings, re-check' },
    { title: 'Ship', detail: 'PR to develop, auto-merge if clean' },
  ],
}

// ---- args ---------------------------------------------------------------
// { id: "007", slug: "grocery-aggregation", spec: "docs/specs/007-grocery-aggregation.md",
//   critical: false, plan: "max" | "pro" }
const A = args || {}
if (!A.id || !A.slug || !A.spec) throw new Error('feature workflow needs args {id, slug, spec}')
const ID = A.id
const BRANCH = `feat/${A.id}-${A.slug}`
const WT = `.claude/worktrees/${A.id}`
const CRITICAL = !!A.critical
const PRO = A.plan === 'pro' // leaner routing when on Claude Pro
const MAX_FIX_ROUNDS = 2

const M = {
  impl: CRITICAL ? 'opus' : 'sonnet',
  check: 'haiku',
  // ADR-025: Fable (dedicated allowance) reviews security/privacy on critical specs.
  secReview: CRITICAL ? 'fable' : !PRO ? 'opus' : 'sonnet',
  review: 'sonnet',
  verify: 'sonnet',
  fix: CRITICAL ? 'opus' : 'sonnet',
  ship: 'haiku',
}

// ---- schemas ------------------------------------------------------------
const IMPL = {
  type: 'object',
  properties: {
    done: { type: 'boolean' },
    branch: { type: 'string' },
    summary: { type: 'string' },
    criteria: { type: 'array', items: { type: 'object', properties: { criterion: { type: 'string' }, verifiedBy: { type: 'string' } }, required: ['criterion', 'verifiedBy'] } },
    leftover: { type: 'string' },
    blockedOn: { type: 'string' },
  },
  required: ['done', 'summary'],
}
const CHECK = {
  type: 'object',
  properties: { pass: { type: 'boolean' }, failures: { type: 'string' } },
  required: ['pass', 'failures'],
}
const FINDINGS = {
  type: 'object',
  properties: {
    findings: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          file: { type: 'string' },
          line: { type: 'integer' },
          severity: { type: 'string', enum: ['blocking', 'should-fix', 'nit'] },
          title: { type: 'string' },
          scenario: { type: 'string' },
          fix: { type: 'string' },
        },
        required: ['file', 'severity', 'title', 'scenario', 'fix'],
      },
    },
    checked: { type: 'string', description: 'What you actually examined (files, paths, probes). Required even when findings is empty.' },
  },
  required: ['findings', 'checked'],
}
const VERDICT = {
  type: 'object',
  properties: { real: { type: 'boolean' }, reason: { type: 'string' } },
  required: ['real', 'reason'],
}
const FIXED = {
  type: 'object',
  properties: { fixed: { type: 'array', items: { type: 'string' } }, notFixed: { type: 'array', items: { type: 'string' } } },
  required: ['fixed', 'notFixed'],
}
const SHIP = {
  type: 'object',
  properties: { prUrl: { type: 'string' }, autoMerge: { type: 'boolean' }, note: { type: 'string' } },
  required: ['prUrl', 'autoMerge'],
}

const ctx = `Spec: ${A.spec}. Branch: ${BRANCH}. Worktree: ${WT} (run all commands inside it). Base: origin/develop.`

// ---- helpers ------------------------------------------------------------
async function runChecks(label) {
  return agent(
    // The full gate runs on CI, not locally: this 4-CPU / 8 GB machine swaps when it runs the full
    // pnpm check + e2e in a worktree (lint ~20 min, typecheck hangs), so local checks stalled for hours.
    `${ctx}\nCI is the check gate; do NOT run pnpm check, lint, tests or e2e locally. Run git and gh OUTSIDE the sandbox (gh needs TLS, and the worktree gitdir is not writable in it). In ${WT}:\n` +
      `1. If there are uncommitted changes, commit them (conventional commit). Bring the branch up to date with \`git fetch origin && git merge --no-edit origin/develop\` ` +
      `(never rebase, never reset --hard, never force-push), then \`git push -u origin ${BRANCH}\`.\n` +
      `2. If no PR exists for ${BRANCH} (\`gh pr view ${BRANCH}\`), open a DRAFT one: \`gh pr create --draft --base develop --head ${BRANCH} --title "${A.id}: wip" --body "Draft: CI gate for the feature workflow."\`.\n` +
      `3. Wait for CI on the pushed head: \`gh pr checks ${BRANCH} --watch --fail-fast --interval 30\` (if it returns before checks start, wait briefly and run it again). ` +
      `Use a long Bash timeout; if the call is moved to the background, wait for it rather than starting a second copy.\n` +
      `Report pass=true only if every check is green (CodeQL "skipping" or "neutral" is fine). On failure, get the failing output with \`gh run view <run-id> --log-failed\` ` +
      `and put the relevant part (≤ 3000 chars) in failures.`,
    { label, phase: 'Checks', schema: CHECK, model: M.check, effort: 'low', agentType: 'scout' },
  )
}

const REVIEWERS = [
  {
    key: 'correctness',
    agentType: 'general-purpose',
    model: M.review,
    prompt:
      'You are the correctness & code-quality reviewer. Review `git diff origin/develop...HEAD` in the worktree for real bugs: logic errors, edge cases, ' +
      'wrong units/rounding, race conditions, error handling, broken types, dead code, missing tests for changed behaviour. Ignore style that lint covers.',
  },
  { key: 'security', agentType: 'security-privacy-reviewer', model: M.secReview, prompt: 'Review the diff per your instructions.' },
  { key: 'architecture', agentType: 'architecture-reviewer', model: M.review, prompt: 'Review the diff per your instructions.' },
  { key: 'requirements', agentType: 'requirements-reviewer', model: M.review, prompt: `Review the diff against the spec ${A.spec} per your instructions.` },
]
// On Pro, non-critical items skip the separate architecture pass (correctness reviewer covers basics).
const ACTIVE_REVIEWERS = PRO && !CRITICAL ? REVIEWERS.filter((r) => r.key !== 'architecture') : REVIEWERS
if (ACTIVE_REVIEWERS.length < REVIEWERS.length) log('Pro mode: architecture reviewer skipped for non-critical item')

async function reviewRound(round) {
  // pipeline: each reviewer's findings get verified as soon as that reviewer finishes
  const perReviewer = await pipeline(
    ACTIVE_REVIEWERS,
    (r) =>
      agent(`${ctx}\n${r.prompt}\nReturn only concrete, specific findings. Empty list if the diff is clean.`, {
        label: `review:${r.key}:r${round}`,
        phase: 'Review',
        schema: FINDINGS,
        model: r.model,
        agentType: r.agentType,
      }),
    (res, r) =>
      parallel(
        (res?.findings || [])
          .filter((f) => f.severity !== 'nit')
          .map((f, i) => () =>
            agent(
              `${ctx}\nA ${r.key} reviewer claims this issue. Try hard to REFUTE it by reading the actual code and tests. ` +
                `Default to real=false if you cannot confirm it concretely.\n` +
                `[${f.severity}] ${f.title}\nFile: ${f.file}:${f.line || '?'}\nScenario: ${f.scenario}\nProposed fix: ${f.fix}`,
              { label: `verify:${r.key}:${i}:r${round}`, phase: 'Verify', schema: VERDICT, model: M.verify, effort: 'medium' },
            ).then((v) => (v && v.real ? { ...f, reviewer: r.key, why: v.reason } : null)),
          ),
      ).then((xs) => ({
        reviewer: r.key,
        unreviewed: !res || !(res.checked || '').trim(),
        confirmed: xs.filter(Boolean),
        nits: (res?.findings || []).filter((f) => f.severity === 'nit'),
      })),
  )
  return perReviewer.filter(Boolean)
}

// ---- 1. implement (with escalation) ---------------------------------------
phase('Implement')
let impl = null
let checks = null
for (let attempt = 1; attempt <= 3; attempt++) {
  const model = attempt >= 3 ? 'opus' : M.impl
  const extra = checks && !checks.pass ? `\nPrevious attempt failed checks. Fix these failures first:\n${checks.failures}` : ''
  impl = await agent(
    `${ctx}\nImplement the spec ${A.spec} following your instructions. Attempt ${attempt}.${extra}\n` +
      `If the spec cannot be implemented without a product/money/irreversible decision from the owner, set done=false and blockedOn to the question.`,
    { label: `implement#${attempt}`, phase: 'Implement', schema: IMPL, model, agentType: 'implementer' },
  )
  if (!impl) continue
  if (impl.blockedOn) {
    log(`Blocked: ${impl.blockedOn}`)
    return { id: ID, status: 'blocked', blockedOn: impl.blockedOn, summary: impl.summary }
  }
  checks = await runChecks(`checks#${attempt}`)
  if (checks && checks.pass) break
  log(`Attempt ${attempt} failed checks${attempt === 2 ? ' — escalating to opus' : ''}`)
}
if (!checks || !checks.pass) {
  return { id: ID, status: 'failed-checks', failures: checks?.failures, summary: impl?.summary }
}

// ---- 2. review → verify → fix loop ----------------------------------------
let round = 1
let lastConfirmed = []
let lastUnreviewed = []
const allNits = []
while (true) {
  const results = await reviewRound(round)
  lastUnreviewed = ACTIVE_REVIEWERS.map((r) => r.key).filter((k) => {
    const res = results.find((x) => x.reviewer === k)
    return !res || res.unreviewed
  })
  const confirmed = results.flatMap((r) => r.confirmed)
  results.forEach((r) => allNits.push(...r.nits))
  log(`Round ${round}: ${confirmed.length} verified finding(s) (${confirmed.filter((f) => f.severity === 'blocking').length} blocking)`)
  lastConfirmed = confirmed
  if (!confirmed.length || round > MAX_FIX_ROUNDS) break

  phase('Fix')
  const list = confirmed.map((f, i) => `${i + 1}. [${f.severity}/${f.reviewer}] ${f.title} — ${f.file}:${f.line || '?'}\n   ${f.scenario}\n   Fix: ${f.fix}`).join('\n')
  await agent(`${ctx}\nApply these verified findings:\n${list}`, {
    label: `fix:r${round}`,
    phase: 'Fix',
    schema: FIXED,
    model: M.fix,
    agentType: 'fixer',
  })
  const recheck = await runChecks(`checks:after-fix:r${round}`)
  if (!recheck || !recheck.pass) {
    await agent(`${ctx}\nChecks fail after fixes. Make them green without reverting the fixes:\n${recheck?.failures}`, {
      label: `fix:checks:r${round}`, phase: 'Fix', schema: FIXED, model: 'opus', agentType: 'fixer',
    })
  }
  round++
}

// ---- 3. ship --------------------------------------------------------------
phase('Ship')
const blockingLeft = lastConfirmed.filter((f) => f.severity === 'blocking')
// Critical items (and any security/privacy finding) never auto-merge with open verified findings:
// the orchestrator fixes them first. Only 'blocking' ones need the owner.
const holdLeft = [
  ...lastConfirmed.filter((f) => CRITICAL || f.reviewer === 'security' || f.severity === 'blocking'),
  // A reviewer that returned nothing (or no `checked` note) did not review: never treat that as clean.
  ...lastUnreviewed
    .filter((k) => CRITICAL || k === 'security')
    .map((k) => ({ severity: 'should-fix', reviewer: k, title: `${k} review returned no result`, file: '-' })),
]
const report = [
  `## Summary\n${impl.summary}`,
  `## Acceptance criteria\n${(impl.criteria || []).map((c) => `- ${c.criterion} — ${c.verifiedBy}`).join('\n') || '- see spec'}`,
  `## Review (${ACTIVE_REVIEWERS.map((r) => r.key).join(', ')}; ${round} round(s))\n` +
    (lastConfirmed.length ? lastConfirmed.map((f) => `- [${f.severity}/${f.reviewer}] ${f.title} (${f.file})`).join('\n') : '- No open verified findings.'),
  allNits.length ? `## Nits (not applied)\n${allNits.slice(0, 15).map((n) => `- ${n.title} (${n.file})`).join('\n')}` : '',
  impl.leftover ? `## Left for later\n${impl.leftover}` : '',
].filter(Boolean).join('\n\n')

const ship = await agent(
  `${ctx}\nIn ${WT} (git and gh OUTSIDE the sandbox): push ${BRANCH} (normal push, never force). The Checks step already opened a draft PR into develop: ` +
    `set its title to "${A.id}: <short conventional title from spec>" and its body to the text below with \`gh pr edit ${BRANCH} --title ... --body-file <file>\`, then \`gh pr ready ${BRANCH}\`. ` +
    `If no PR exists, open one with \`gh pr create --base develop --head ${BRANCH}\` and that title and body. ` +
    `Body (append the line "🤖 Generated with [Claude Code](https://claude.com/claude-code)"):\n\n${report}\n\n` +
    (blockingLeft.length
      ? `Blocking findings remain: add label "needs-you" and DO NOT enable auto-merge.`
      : holdLeft.length
      ? `Open findings remain on a critical/security item: DO NOT enable auto-merge and DO NOT add any label. Set autoMerge=false.`
      : CRITICAL
      ? `Critical item: DO NOT enable auto-merge (the orchestrator runs a separate Fable safety/privacy re-review before merging). Set autoMerge=false.`
      : `Enable auto-merge: \`gh pr merge --auto --squash --delete-branch\`. Set autoMerge=true if the command succeeded.`),
  { label: 'ship', phase: 'Ship', schema: SHIP, model: M.ship, effort: 'low', agentType: 'scout' },
)

return {
  id: ID,
  status: blockingLeft.length ? 'needs-review' : holdLeft.length ? 'needs-fix' : 'shipped',
  pr: ship?.prUrl,
  autoMerge: ship?.autoMerge,
  openFindings: lastConfirmed.length,
  rounds: round,
}
