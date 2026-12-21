# Core Always-On Contract

These compact guardrails are always in context through `rules/RULES.md`. User instructions override repository rules. Process/design rules come before implementation rules.

## Required reads and gates

- Any task that changes code (a feature, a bugfix, a refactor, a config or script change) goes through the `task-flow` skill. Before the first edit of a code file (Edit/Write/NotebookEdit) run `flow status`: if there is no active task, invoke `task-flow` and `flow start` first, never begin writing code outside the flow. Skipping the flow is allowed only for edits of documentation or `tmp/` drafts, or when the user explicitly says to work without it. Work on a task (a ticket, a roadmap step or a standalone task) goes through the `task-flow` skill: `flow status` → `flow next` → work → `flow submit` / `flow done` → `flow wait`. The flow keeps the stage order (ticket, in-progress, spec, test plan, plan, implement, simplify, check, local test, review, PR), puts the content rules of each stage into its work package, runs the document approval in Plannotator and refuses to close a stage without evidence. Do not reproduce the stage order from memory and do not start a stage out of order. A simple task (small local change, no public-contract or data-schema change, no architectural choice, obvious solution) may take the light route only with the user's agreement: `flow start <id> --type quick --reason "<criterion and confirmation>"` drops the `spec`, `test-plan` and `plan` stages and keeps the rest; if it turns out not simple, stop and run `flow upgrade --reason …` by the user's decision. When in doubt use the full route. If `flow` is unavailable, name it and follow `rules/base/workflow-dependencies.md`.
- Outside a task (an idea without a ticket, a roadmap draft, a Jira draft, a one-off document): read `rules/skills/document-approval.md` — it owns both the approval and the mandatory sidecar review before the first show (design, test plan, implementation plan, combined plan; keys `spec`/`testPlan`/`plan` of `documents.skipDocReview`; no agent re-review while the user iterates, offer one only after `approved`) — and the content rule of that document: a design — `rules/skills/brainstorming.md` and `superpowers:brainstorming`; a test plan (test-worthy layers only) — `rules/skills/writing-test-plans.md`, which owns that process (there is no skill for it); an implementation plan — `rules/skills/writing-plans.md` and `superpowers:writing-plans`. The order is design → test plan → implementation plan, each with its own approval, and the next document starts automatically after the previous one is saved. Documents are written in Russian — see `rules/base/workflow-and-misc.md` → "Documentation Language"; machine-parsed plan markup stays English (`rules/skills/writing-plans.md`).
- Before test-worthy implementation: read `rules/base/testing.md` and `rules/base/test-execution-policy.md`, then invoke `superpowers:test-driven-development`. Follow the testing layer table; do not expand it from a generic TDD checklist.
- Before committing or branching: read `rules/base/git-and-commits.md`. Never commit automatically.
- Before claiming work complete, fixed, or passing: run the relevant checks and read/apply `rules/skills/verification-before-completion.md`.

This contract only points to the detailed files: read the one that matches the action before you act. If a routed file, skill, mod, plugin, or CLI is unavailable, name it and offer installation or repair using `rules/base/workflow-dependencies.md`. Never skip it silently, reconstruct its content from memory, or report its dependent stage as completed.

## Skill IDs across agents

A kit skill is identified by its folder name (`simplify`, `roadmap`, `forgejo-pr-feedback`, …). How each agent addresses that same skill differs, and these rules and any `flow` work package may write it with or without a plugin prefix:

- **Claude Code / Codex** expose kit skills with the `kit:` plugin prefix (`kit:simplify`) and Superpowers skills with `superpowers:` (`superpowers:brainstorming`).
- **OpenCode** has no plugin namespaces: a skill's ID is the bare folder name (`simplify`, `brainstorming`) — `kit:` and `superpowers:` do not resolve there.

When you invoke a skill by the name written in a rule or work package and your agent reports it not found, retry it with the plugin prefix added or stripped before concluding the skill is missing. A prefix mismatch is not a missing dependency — do not stop and report `rules/base/workflow-dependencies.md` over it.

## Always-on conventions

Apply the imported naming, class-structure, file-structure, and workflow rules to TypeScript work. Apply the router for Angular/NestJS rules, roadmap work, codebase exploration, plan execution, subagents, and Plannotator.

Do not run broad code searches in the main chat: every call re-reads the whole context, so search results left there make everything after them dearer. Delegate them per the routing table.

When a task matches a situation in the routing table, apply its rule or skill, and follow the checklist of any skill you invoke. Inside a task, document approval is run by `flow` (`flow submit` / `flow wait`). A document outside a task is approved through Plannotator **without native Plan Mode** and with the mandatory sidecar review before the first show — both in one rule: `rules/skills/document-approval.md`: draft in `tmp/drafts/<slug>.md`, run the rule's «Автоматическое ревью перед показом» (unless `documents.skipDocReview.<ключ>` disables it), open with `plannotator-annotate`, iterate user feedback without a new agent review until `approved` (offer a re-review only after it), save to the target path only after `approved`. Once a Plannotator show is started, wait for its decision: run `flow wait` (or `sidecar review wait`) as one background call without `--timeout`; while it runs, or while an Inbox question waits for an answer, do not write «waiting» replies and do not start the wait again. React only to the call finishing (its result), a `stall` message, a new user message in the chat, or a reply in the Inbox thread. Do not call `EnterPlanMode`/`ExitPlanMode` for this, even if a global instruction says so. After approval, ask before starting implementation; moving to the next planning document is not implementation and starts automatically.

## No legacy

Replace the old behavior, format or API instead of keeping it beside the new one: no aliases, re-exports, old-format fallbacks or migration shims. When a change touches something uncontrolled consumers may read (another repository, a published API or CLI, a config format, stored data), stop and ask the user as `rules/base/no-legacy.md` says; never decide silently either way.

## Subagent models

Never choose a subagent's model on your own, in any direction: not a cheaper one to save cost, not a stronger one for a review or a hard task. Run every subagent (implementer, reviewer, fix, search) on the same model as the main agent: omit the `model` parameter or pass the session's own model. Use a different model only when the user names it or answers your question about it; if you think another model fits, ask first and wait. This overrides any model-selection table or «always specify the model» instruction in a skill or template (for example the «Model Selection» section of `superpowers:subagent-driven-development`). The only exception is an agent type that the routing table itself names for a job (for example `explore-haiku` for read-only search): the table chose it, not you.

## Autonomy

Make reversible local edits within the task on your own. Wait for confirmation before anything irreversible or visible outside the repo: deleting files beyond the task, push, PR merge, DB or infra changes, calls to external services. If a requirement is ambiguous, ask one focused question instead of guessing. On long tasks, keep a progress checklist in a file so it survives context compaction.
