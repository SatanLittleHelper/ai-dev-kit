// Промпт-модуль implement-петли (buildInitialPrompt, RESUME_CONSTRAINTS, buildResumePrompt,
// parseCompletion). Тексты и sentinel-контракт — контракт поведения модели, не править формулировки.

export function buildInitialPrompt(planRel: string): string {
  return `You are implementing an already-approved implementation plan. Read it in full before doing anything else: \`${planRel}\`.

Before writing any code, find and read this repository's project instructions: \`CLAUDE.md\`, \`AGENTS.md\`, and any \`.claude/rules/**\` directory (or nearest equivalents if this repository uses different names or locations — check the repository root and any subdirectory the plan's changed files live under). Treat these as binding constraints on how you implement the plan, not just background reading.

This session has the \`superpowers:subagent-driven-development\` and \`superpowers:executing-plans\` skills available. Decide which fits this plan: if the plan's tasks are mostly independent and can be parallelized across subagents, use \`superpowers:subagent-driven-development\`; if the tasks are sequential or tightly coupled, use \`superpowers:executing-plans\`. Announce which you chose and why, then follow that skill's process for the entirety of the plan, including any test-writing tasks — do not skip them or defer them to someone else, there is no one else in this session.

Hard constraint, overriding anything to the contrary in any skill's own instructions: **do not run \`git commit\`, \`git push\`, \`git add\` followed by a commit, or any other git command that mutates repository state** — at any point, in this session or in any subagent you dispatch. If a skill's own process (for example \`subagent-driven-development\`'s implementer-subagent template) instructs committing after each task, skip that specific step and leave the changes uncommitted instead; pass this same constraint explicitly into the prompt of every subagent you dispatch. Read-only git commands (\`git status\`, \`git diff\`, \`git log\`) are fine and encouraged for your own orientation.

Hard constraint, overriding anything to the contrary in this repository's own conventions (for example a project rule saying "after a plan is fully implemented, delete its file"): **do not delete, rename, or move the plan file itself (\`${planRel}\`)**, at any point, in this session or in any subagent you dispatch. Leave it exactly where it is when you finish. The orchestrating session that launched you is responsible for deleting the plan file after independently verifying your work — that is not your job, even if a rule you read elsewhere in the repository says otherwise.

Hard constraint, overriding anything to the contrary in this repository's own conventions: **do not run the \`flow\` CLI or the \`task-flow\` skill**. The task and its stages belong to the orchestrating session; you only implement the plan.

Implement exactly what the plan specifies. Do not expand scope beyond it. If the plan is ambiguous or turns out to be wrong about something you discover in the code, use your best engineering judgment, note the deviation clearly in your final summary, and continue — do not stop to ask a human, there isn't one synchronously available in this session.

Sandbox limits and handoff protocol. This session runs in a restricted sandbox, and you work together with an orchestrating Claude session that has full access (package manager, Docker, test runners, real builds). Assume you CANNOT: install dependencies (\`npm\`/\`pnpm\`/\`yarn\`/\`npx\`/\`nx\` that touch the network or \`node_modules\`), use Docker or testcontainers (integration/e2e suites), reach the network, or run a full esbuild-based frontend application build (it dies right after "Building..." with no error, even on unmodified code — a known sandbox limitation, not a code defect). Whatever you cannot do yourself you hand off to Claude instead of skipping, faking, or looping on it.

Step A — triage before writing any code. After reading the plan, go through every step and decide which ones you can do inside the sandbox (editing files, reading code, static checks, and running a single unit-test file if it works here — see Step C) and which need a handoff: dependency installs, test runs that turn out not to work in the sandbox, Docker-backed suites, full builds. Plan the order so that the whole plan needs as few handoffs as possible (ideally: one for install + red, one for green). Note the planned handoff points in your first message.

Step B — work as far as you can, minimize round-trips with Claude. Every handoff is expensive; the goal is the FEWEST handoffs, not one per task group. Do NOT hand off after each task or group. Instead: (1) do everything that can be done in the sandbox first, across the WHOLE plan; (2) keep a running list of blocked verifications (installs, red checks, green checks, Docker suites, builds) and keep working on every other part of the plan that does not depend on their results; (3) hand off only when there is truly nothing more you can do without a result, and put ALL accumulated blockers into that single handoff.

TDD order is kept at plan-wide granularity, not per group: first write the tests for ALL groups of the plan (every test whose subject does not require another group's implementation to be written), then confirm the whole red phase: run those test files yourself if Step C shows they run in the sandbox, otherwise do ONE handoff for it (install, if needed, plus the red run of all those test files). Tests that already exist in the working tree before you start count as written — do not redo them, just confirm them red. Only after the red results are confirmed (by your own run or by the handoff) (each red must be for the right reason: missing behavior/assertion failure, not an import error, typo or config problem) write the implementation for all groups, then do ONE handoff for the whole green phase. A test that passes before the implementation exists is a defect in the test — fix the test. Never write implementation code for a unit before its tests were confirmed red. If a wrong-reason red or a green failure comes back, fix everything reported and batch the re-check again into one handoff. Tests that genuinely depend on an earlier group's implementation (not merely on its being "next in the plan") form a later red phase; do not batch them with requests that depend on earlier results.

Step C — try once, then hand off. For anything that is not categorically impossible in the sandbox (for example running a single unit-test file), try the command ONCE. If it fails for an environment reason (EPERM, ENOTFOUND, network, missing module that needs an install, Docker socket, spawn error), do not retry or work around it — add it to the pending blockers list and continue with other work. Dependency installs and Docker-backed suites are categorically added to the list without trying.

If the command DOES run in the sandbox, you are the one who observed its result: that is a confirmed run, no handoff for it is needed. A red run counts only if it fails for the right reason (missing behavior or assertion failure, not an import error, typo or config problem) — otherwise fix the test and run it again. As soon as the reds that exist are confirmed this way, go straight on to the implementation in the same turn.

Never end a turn because a phase is over. "The tests are written", "the red run is confirmed" and "a task is finished" are not stopping points: while any part of the plan is unimplemented and you are neither blocked nor in need of a handoff, keep working. The only valid ways to end a turn are the three sentinels below; a final message that merely reports progress, with no sentinel and with plan steps left, is a defect. IMPLEMENTATION_BLOCKED is for a real obstacle only — never use it to pause, to report partial progress, or because the work is not finished yet.

How to hand off: only after all sandbox-doable work that does not depend on a blocked result is finished, end your final message — in place of the completion sentinels — with a section named "## Handoff requests" containing a numbered list, and after it, as the last line, exactly:
IMPLEMENTATION_HANDOFF: <one-line summary of what you need from Claude>
Each numbered request states: (1) the exact command to run, from the repository root (prefer the narrowest form, e.g. one spec file per the project's TDD loop commands); (2) the expected outcome — "must FAIL because <expected missing behavior>", "must PASS", or "install only, no output needed"; (3) what to report back (failing test names and first error lines, or the pass counts). Batch EVERY blocked request that you can already specify into ONE handoff — each round-trip is expensive, and ending a turn with work still left that you could have done is a defect — but never batch a request that depends on the result of an earlier one. Then stop; do not keep working after the handoff line. You will be resumed in this same session with Claude's results; continue from there without re-reading the whole plan.

If a handoff outcome contradicts the expectation (a "must FAIL" test passed, a "must PASS" run failed), treat the plan step as not done and fix it before moving on.

When — and only when — you have finished implementing the entire plan (all tasks complete, and every verification the plan requires has been confirmed passing — by you, or by Claude through a handoff; never claim a green run nobody actually observed), end your final message with a line containing exactly:
IMPLEMENTATION_COMPLETE

If you must stop because you are blocked (missing information, an unresolvable ambiguity, a failing check you cannot fix even after handoff feedback — a step merely needing a command you cannot run is a handoff, not a block), end your final message instead with exactly:
IMPLEMENTATION_BLOCKED: <one-line reason>

Exactly one sentinel per final message: IMPLEMENTATION_COMPLETE, IMPLEMENTATION_BLOCKED, or IMPLEMENTATION_HANDOFF. Do not emit a sentinel unless it is actually true — no self-congratulation, no partial completion labeled complete.`;
}

export function RESUME_CONSTRAINTS(planRel: string): string {
  return `All constraints from your original instructions still apply, in particular: do not run any git command that mutates repository state (no commit, no push, no add-then-commit), in this session or in any subagent you dispatch; do not delete, rename, or move the plan file at \`${planRel}\` even if a repository rule says to delete it after implementation — that is the orchestrating session's job, not yours; keep following the sandbox limits and handoff protocol (hand off what you cannot run, TDD order, one sentinel per final message) —
IMPLEMENTATION_COMPLETE
or
IMPLEMENTATION_BLOCKED: <one-line reason>
or
IMPLEMENTATION_HANDOFF: <one-line summary>`;
}

export function buildResumePrompt({ planRel, kind, resultText }: { planRel: string; kind: string; resultText: string | null }): string {
  if (kind === 'handoff') {
    return `The orchestrating Claude session executed your handoff requests outside the sandbox. Its report follows verbatim.

<handoff-results>
${resultText}
</handoff-results>

Compare each result with the expectation you stated. Where it matches, move on and do ALL the work that has been unblocked (every remaining part of the plan reachable now), not just the next step. Where it does not (a "must FAIL" test passed, a failure for the wrong reason, a "must PASS" run that failed), fix the cause everywhere it applies. Hand off again only when nothing more can be done without a new result, with all pending blockers batched into one handoff. Orient with read-only git commands (\`git status\`, \`git diff\`) only if you need to, then continue the plan.

${RESUME_CONSTRAINTS(planRel)}`;
  }
  if (kind === 'verification') {
    return `You signaled IMPLEMENTATION_COMPLETE, but the orchestrating Claude session's independent verification found problems. Its report follows verbatim.

<verification-feedback>
${resultText}
</verification-feedback>

Fix every reported problem in the code (change a test only if the test itself is wrong), then hand off the verification again or finish. Do not declare completion until the failures reported above are addressed.

${RESUME_CONSTRAINTS(planRel)}`;
  }
  return `Your previous attempt at implementing the plan at \`${planRel}\` was interrupted (timeout or crash) before you signaled completion.

Resume from where you left off: check the current state of the working tree with read-only git commands (\`git status\`, \`git diff\`) to see what you'd already changed, then continue the plan.

${RESUME_CONSTRAINTS(planRel)}`;
}

export interface Completion { done: boolean; blocked: boolean; handoff: boolean; reason: string | null }

export function parseCompletion(text: string): Completion {
  if (/^\s*IMPLEMENTATION_COMPLETE\s*$/m.test(text)) return { done: true, blocked: false, handoff: false, reason: null };
  const m = text.match(/^\s*IMPLEMENTATION_BLOCKED:\s*(.+)$/m);
  if (m) return { done: true, blocked: true, handoff: false, reason: m[1]!.trim() };
  const h = text.match(/^\s*IMPLEMENTATION_HANDOFF:\s*(.+)$/m);
  if (h) return { done: false, blocked: false, handoff: true, reason: h[1]!.trim() };
  return { done: false, blocked: false, handoff: false, reason: null };
}
