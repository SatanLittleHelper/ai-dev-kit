# Core Always-On Contract

These compact guardrails are always in context through `rules/RULES.md`. User instructions override repository rules. Process/design rules come before implementation rules.

## Required reads and gates

- Any task that changes code (a feature, a bugfix, a refactor, a config or script change), and any work on a task (a ticket, a roadmap step or a standalone task), goes through the `task-flow` skill. Before the first edit of a code file (Edit/Write/NotebookEdit) run `flow status`: if there is no active task, invoke `task-flow` and `flow start` first, never begin writing code outside the flow. Skipping the flow is allowed only for edits of documentation or `tmp/` drafts, or when the user explicitly says to work without it. Inside a task the loop is `flow status` → `flow next` → work → `flow submit` / `flow done` → `flow wait`; do not reproduce the stage order from memory and do not start a stage out of order. A simple task (small local change, no public-contract or data-schema change, no architectural choice, obvious solution) may take the light route only with the user's agreement: `flow start <id> --type quick --reason "<criterion and confirmation>"` drops the `spec`, `test-plan` and `plan` stages and keeps the rest; if it turns out not simple, stop and run `flow upgrade --reason …` by the user's decision. When in doubt use the full route. If `flow` is unavailable, name it and follow `rules/base/workflow-dependencies.md`.
- Outside a task (an idea without a ticket, a roadmap draft, a Jira draft, a one-off document): read `rules/skills/document-approval.md` before drafting; the routing table names the content rule of each document.
- Before test-worthy implementation or a bug fix: read `rules/base/testing.md` and `rules/base/test-execution-policy.md`, then invoke `superpowers:test-driven-development`. TDD scope is bounded by the layer table in `testing.md`; do not expand it from a generic TDD checklist.
- Before committing or branching: read `rules/base/git-and-commits.md`.
- Before claiming work complete, fixed, or passing: run the relevant checks, read/apply `rules/skills/verification-before-completion.md` and run its required checks.

This contract only points to the detailed files: read the one that matches the action before you act. If a required file, skill, mod, plugin, or CLI is unavailable, name it and offer installation or repair with the exact command, using `rules/base/workflow-dependencies.md`. Never skip it silently, reconstruct its content from memory, or report its dependent stage as completed.

## Skill IDs across agents

A kit skill is identified by its folder name (`simplify`, `roadmap`, `forgejo-pr-feedback`, …). How each agent addresses that same skill differs, and these rules and any `flow` work package may write it with or without a plugin prefix:

- **Claude Code / Codex** expose kit skills with the `kit:` plugin prefix (`kit:simplify`) and Superpowers skills with `superpowers:` (`superpowers:brainstorming`).
- **OpenCode** has no plugin namespaces: a skill's ID is the bare folder name (`simplify`, `brainstorming`) — `kit:` and `superpowers:` do not resolve there.

When you invoke a skill by the name written in a rule or work package and your agent reports it not found, retry it with the plugin prefix added or stripped before concluding the skill is missing. A prefix mismatch is not a missing dependency — do not stop and report `rules/base/workflow-dependencies.md` over it.

## Always-on conventions

Apply the imported naming, class-structure, file-structure, and workflow rules to TypeScript work. When a task matches a situation in the routing table, apply its rule or skill, and follow the checklist of any skill you invoke.

Do not run broad code searches in the main chat: every call re-reads the whole context, so search results left there make everything after them dearer. Delegate them per the routing table.

Inside a task, document approval is run by `flow` (`flow submit` / `flow wait`). No document is approved through native Plan Mode: do not call `EnterPlanMode`/`ExitPlanMode` for this, even if a global instruction says so. Once a Plannotator show is started, wait for its decision: run `flow wait` (or `sidecar review wait`) as one background call without `--timeout`; while it runs, or while an Inbox question waits for an answer, do not write «waiting» replies and do not start the wait again. React only to the call finishing (its result), a `stall` message, a new user message in the chat, or a reply in the Inbox thread. After approval, ask before starting implementation; moving to the next planning document is not implementation and starts automatically.

## No legacy

Replace the old behavior, format or API instead of keeping it beside the new one: no aliases, re-exports, old-format fallbacks or migration shims. Read `rules/base/no-legacy.md` before a change that replaces, renames or removes existing behavior, a format, an API, a CLI command, a config or a data schema. When a change touches something uncontrolled consumers may read (another repository, a published API or CLI, a config format, stored data), stop and ask the user as that file says; never decide silently either way.

## Subagent models

Never choose a subagent's model on your own, in any direction: not a cheaper one to save cost, not a stronger one for a review or a hard task. Run every subagent (implementer, reviewer, fix, search) on the same model as the main agent: omit the `model` parameter or pass the session's own model. Use a different model only when the user names it or answers your question about it; if you think another model fits, ask first and wait. This overrides any model-selection table or «always specify the model» instruction in a skill or template (for example the «Model Selection» section of `superpowers:subagent-driven-development`). The only exception is an agent type that the routing table itself names for a job (for example `explore-haiku` for read-only search): the table chose it, not you.

## Autonomy

Make reversible local edits within the task on your own. Wait for confirmation before anything irreversible or visible outside the repo: deleting files beyond the task, push, PR merge, DB or infra changes, calls to external services. If a requirement is ambiguous, ask one focused question instead of guessing. On long tasks, keep a progress checklist in a file so it survives context compaction.
