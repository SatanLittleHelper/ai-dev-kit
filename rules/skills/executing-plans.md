# Executing Plans Conventions

Если согласованный документ отсутствует, сначала восстановите его; подтверждённое удаление оформляется `flow reset-missing <стадия> --evidence <путь> --reason "<причина>"`. Техническое исправление маркеров плана после исчерпанного ревью — `flow recover-plan --task <id>`, затем правка только маркеров и `flow submit`; история сохраняется, а `flow restart` применяется для содержательной переработки другой задачи.

## Overview

**REQUIRED SUB-SKILL:** Invoke `superpowers:executing-plans` — it owns the actual execution/review-checkpoint process. This file is a required layer on top: how mechanically to trust the plan, and what not to do around commits.

## Rules

- **Reread the plan before executing**, and check it for contradictions with the repository's current state — the repo may have moved since the plan was written.
- **A detailed plan is ready for mechanical execution.** Do not ask a subagent to redesign the solution, or reread the whole plan itself, when the plan already contains exact steps and interfaces — that's re-litigating a decision already made at plan-writing time.
- **Execute tasks in the order the plan defines**, not reordered for convenience. The plan orders tasks by test layer (unit → integration → e2e), following its approved test plan; keep that order.
- **If a test plan exists, read it alongside the plan.** Its test IDs are the traceability between what each test verifies and the task that implements it. Do not add, drop, or reinterpret a case while executing; a wrong or missing case goes back to the test-plan stage. Delete the test plan together with the implementation plan.
- **No full-suite pass — not per task and not at the end of the plan.** The agent never runs the full build/type-check/lint/whole-suite: the project's pre-push hook and the PR-stage CI verify the full set, failures surface at PR creation (`rules/base/test-execution-policy.md`). TDD's own per-step scoped test runs (verify-red/verify-green) inside each task stay required throughout — don't drop them, they are the only runs on this stage.
- **The native skills' full-suite steps do not run:** `finishing-a-development-branch`'s "Verify Tests" and `implementer-prompt.md`'s "run the full suite once before committing" are superseded by pre-push/CI — see also `rules/skills/subagent-driven-development.md`.
- **No `git add`/`git commit`/PR creation without a direct request from the user** — see `rules/base/git-and-commits.md` for the general rule this instance follows.

## Common Mistakes

| Mistake | Fix |
|---|---|
| Starting execution without rereading the plan first | Reread it — the repo may have drifted since it was written |
| Asking an implementer subagent to redesign a step the plan already specifies exactly | Trust the plan; only escalate if it's genuinely wrong for the current repo state |
| Running the *full* build/lint/test suite after each task or "once at the end" | Don't: the agent never runs the full suite — pre-push and CI verify it; run only TDD's own scoped single-test verify-red/verify-green inside each in-scope task |
| Committing after finishing all tasks without being asked | Leave changes uncommitted; the user commits or asks explicitly |
