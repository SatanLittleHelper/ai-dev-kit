# Subagent-Driven Development Conventions

## Overview

**REQUIRED SUB-SKILL:** Invoke `superpowers:subagent-driven-development` — it owns the actual delegation loop. This file is a required layer on top: what context to load before delegating, what goes in a subagent's prompt, model choice, and review cadence.

## Rules

- **Native Plan Mode is not required** for this workflow — go straight to reading the plan and delegating tasks. Don't enable Plan Mode solely to use this workflow, unless the user or another skill separately requires it.
- **Before delegating, read the project's own durable context** — its memory file, the target subagent's role definition, and the rules relevant to the task's scope. The dispatching agent does this itself; a subagent doesn't read these on its own.
- **Pass a full context packet explicitly in each subagent's prompt:** goal, scope, interfaces, applicable constraints (including which stack-convention rules to apply, and `rules/base/minimal-change.md` — a subagent doesn't discover rules from a bare task description and does not see the always-on rules), the chosen workflow mode, verification policy, and readiness criteria.
- **Never choose a subagent's model yourself.** Implementation, fix and review subagents run on the same model as the main agent (omit `model` or pass the session's own); the skill's «Model Selection» table and its «always specify the model» instruction do not apply. A different model only when the user names it or answers your question about it (`rules/core.md` → «Subagent models»).
- **Implementer subagents never commit** — explicitly forbid `git commit` in the prompt; changes stay uncommitted (see `rules/base/git-and-commits.md`).
- **The implementer subagent writes its task's test itself, test-first**, when the task falls in `rules/base/testing.md`'s test-worthy scope — per TDD, the same pass that writes the code writes its test, before the code exists. State this explicitly in the subagent's prompt (alongside which stack-convention rules apply) rather than assuming it infers it; don't route test-writing to a separate role by default (see `rules/base/testing.md`).
- **Give each implementer its test IDs and their test-plan entries**, when the plan has a test plan: the IDs of the task, each case's Дано / Когда / Тогда and what it catches («Ловит»). The implementer writes tests only for those IDs; a case that looks wrong is reported back, not changed. Dispatch tasks in the plan's layer order (unit → integration → e2e).
- **No review inside this skill.** After all implementation tasks are done nothing is run: the code review is a separate step after implementation (the `check` stage of the task flow), and the full suite/build/lint is verified by the project's pre-push hook and the PR-stage CI (`rules/base/test-execution-policy.md`). Don't run a task-by-task review unless there's an explicit risk, blocker, or user request.
- **The superpowers template lines about the full suite do not apply:** `implementer-prompt.md`'s "run the full suite once before committing" and the fix-contract's re-run mean only the scoped red/green runs on the covering files; the implementer, fixer and reviewer subagents never launch the full suite.

## Common Mistakes

| Mistake | Fix |
|---|---|
| Entering Plan Mode "just in case" before this workflow | Skip it — go straight to delegation |
| Dispatching a subagent with only "implement X" and no explicit constraints/rules list | Build the full context packet first — the subagent has no other way to see it |
| Picking a subagent's model yourself (cheaper for an implementer, stronger for a reviewer) | Same model as the main agent; ask the user before using any other |
| An implementer subagent runs `git commit` after finishing its task | Forbid it explicitly in the prompt |
| Reviewing after every single task | Don't: the review is the separate `check` step |
