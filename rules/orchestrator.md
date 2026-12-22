# Orchestrator

This file is always in context through `rules/RULES.md`. It routes work to detailed rules that are loaded only when their situation occurs. `@import` expands only inside the `RULES.md` chain; a file reached later with `Read` does not expand its own `@` references.

## Routing

| Situation | Required action |
|---|---|
| Any code change, or work on a task (ticket, roadmap step, standalone task) | Before the first code edit run `flow status`; with no active task invoke `task-flow` and `flow start`. Invoke `task-flow`; the flow enforces the stages, approvals and evidence. A simple task, with the user's agreement: the light route `flow start --type quick` (see `task-flow`) |
| Idea, new behavior, or architecture | Outside a task: Read `rules/skills/brainstorming.md`, then invoke `superpowers:brainstorming`; mandatory design review (`--type=design`) and approval per `rules/skills/document-approval.md` → «Автоматическое ревью перед показом» |
| Test plan before the implementation plan (test-worthy layers) | Outside a task: Read `rules/skills/writing-test-plans.md`; the review loop (`--type=test-plan`) and approval run per the one rule `rules/skills/document-approval.md` → «Автоматическое ревью перед показом»; a small task (single-task plan) gets one combined document instead (key `plan`) |
| Multi-step plan before implementation | Outside a task: Read `rules/skills/writing-plans.md`, then invoke `superpowers:writing-plans`; validate the draft through the one rule `rules/skills/document-approval.md` → «Автоматическое ревью перед показом» (`--type=plan`), then approve per the same rule |
| A change replaces, renames or removes existing behavior, a format, an API, a CLI command, a config or a data schema | Read `rules/base/no-legacy.md` before the change; ask the user about uncontrolled consumers as it says |
| Test scope, assertions, or coverage | Read `rules/base/testing.md` |
| Test-worthy implementation or bug fix | Read `rules/base/testing.md` and `rules/base/test-execution-policy.md`, then invoke `superpowers:test-driven-development` |
| Commit or branch | Read `rules/base/git-and-commits.md` |
| Claim work complete, fixed, or passing | Read `rules/skills/verification-before-completion.md` and run its required checks |
| Test the current changes by hand ("протестируй изменения", "test my changes") | Invoke `testing-changes` |
| Create a PR ("сделай ПР", "open a PR") | В Codex используйте навык `pr-flow` из плагина `kit`. В Claude Code следуйте инструкциям мода из `kit`, в OpenCode — инструкциям плагина `pr-flow-opencode`. Если PR-flow недоступен, прочитайте `rules/base/workflow-dependencies.md`. |
| Required skill, mod, plugin, or CLI is unavailable | Read `rules/base/workflow-dependencies.md`; name the dependency and offer installation with the exact command |
| Execute a written plan via subagents | Read `rules/skills/subagent-driven-development.md` |
| Execute a written plan with checkpoints | Read `rules/skills/executing-plans.md` |
| Long-running Plannotator process | Read `rules/skills/plannotator.md` |
| NestJS code | Read `rules/nestjs/index.md`, then the relevant topic file(s) |
| Angular code | Read `rules/angular/index.md`, then the relevant topic file(s) |
| Write a Jira task ("напиши задачу", "сделай задачу") | Invoke `jira-writer` |
| Read or change Jira (a ticket key or link, status, comment, description) | Use only the kit `jira` CLI (`jira-writer` → "Creating the issue in Jira" has the invocation), never Jira MCP tools. If the CLI has no command for the action, say so |
| Work on a task that has a Jira ticket (with or without `task-flow`) | Before starting, read it with its images, once per session (`jira-writer` → "Reading an issue") |
| Roadmap work | Invoke `roadmap` |
| Read a Confluence page or another web page by a link ("прочитай страницу", "что в этой ссылке") or find Confluence pages by keywords when there is no link ("найди страницу в Confluence", "search confluence") | Invoke `reading-external-pages`; do not read the page through MCP, WebFetch or `curl` into the chat |
| Find or explore code: unknown location, sweep over names or usages, 3+ files to scan | Delegate the search to a read-only search subagent if your agent has one (Claude Code: `explore-haiku`, or `Explore` when the question needs reasoning; Codex/OpenCode: their read-only/explore agent). State in the prompt what to return: `path:line` references and a short conclusion, no file contents. Read files yourself only once you know which ones to change |
| Shared vs personal file | Read `rules/base/local-vs-shared.md` |
| Artifact or temp-file location | Read `rules/base/artifacts-and-tmp.md` |

Never silently skip a missing routed skill or file. Follow `rules/base/workflow-dependencies.md`; do not reconstruct missing content from memory or claim the dependent stage was completed.

## Chaining

- Inside a task the order of documents and stages is kept by `flow` (see `task-flow`). Outside a task: design → implementation plan (a test plan first when a layer is test-worthy), each document with its own Plannotator approval and the mandatory sidecar review before the first show — after the user starts reviewing, iterate with the user without a new agent review until `approved`, offer a re-review only after it — one rule: `rules/skills/document-approval.md` → «Автоматическое ревью перед показом». Once a Plannotator show is started, wait for its decision before ending the turn; then implementation via TDD when in scope → verification → commit.
- For a NestJS/Angular plan, `writing-plans.md` handles stack detection and required stack reads; do not repeat them before drafting.
- For inline stack implementation outside a plan, read the relevant index and topic directly.
- TDD scope is bounded by `testing.md`'s layer table.
- Before delegation, read the project's durable context, role definition, and applicable rules; pass each subagent its goal, scope, interfaces, constraints, workflow, verification policy, and readiness criteria. Forbid commits in implementer prompts.

## Project config

When a routed rule needs a project value, read `.claude/dev-conventions.json` once and, if it exists, `.claude/dev-conventions.local.json` (personal overrides; the local file wins per key, merged recursively; never commit it). If the value is needed but absent, ask and save it; never invent it.

Keys: `ticketPrefix` (commit and branch prefix, `rules/base/git-and-commits.md`); `documents` (per-stage document-approval policy read by `flow` and by `rules/skills/document-approval.md`: `skipPlannotator.<spec|testPlan|plan>` closes the Flow stage without a Plannotator show only after the sidecar review converges, `skipDocReview.<spec|testPlan|plan>` disables the mandatory automatic review; only an explicit `true` enables a skip, everything else keeps the default flow, `rules/core.md`); `jira` (`baseUrl` of the Jira instance, `defaultIssueType` and optional `dryRun` — when `true`, the `jira` CLI of the `jira-writer` skill only fills the form without creating the issue until `--no-dry-run` is passed; the Jira project key is `ticketPrefix`; `bugTypes` — issue type names treated as a bug (default «Баг», «Ошибка», «Дефект», `Bug`): a bug takes the bug path of `task-flow` and goes to testing to its reporter; `testerEmail` — default assignee of other types when `forgejo-pr-feedback` moves a merged task to «Тестирование» (`jira after-merge`): if it is absent, the skill asks once and the CLI saves it); `testing` (`kit:testing-changes` skill settings); `sidecar` (shared by `sidecar-implement` and `doc-review`: `profiles.<name>` — `codex` by default and `local` (your own OpenAI-compatible model server, shipped with `YOUR-…` placeholders to fill in), both added by `setup.sh` / `update-ai-dev-kit` — with `model`, `effort`, `timeoutMin` and a backend: inline `provider {baseUrl, envKey}`, `modelProvider` or `codexProfile`; role sections `implement` / `review` choose the default profile per skill. The API key lives only in the env var named by `envKey`, never in this file); `launch` (`agent` — the Orca agent id from `orca agent installed` that `roadmap launch` starts in each new worktree; when absent `launch` returns `needs-input`, ask once and save it in `.claude/dev-conventions.local.json`); `pages` (`confluence.baseUrl` of the Confluence instance, optional `maxBytes` and `autoExclude` of the `pages` tool; the token is only in `CONFLUENCE_TOKEN` and never in these files). The skills have defaults and handle missing keys themselves, so do not ask for them (except `launch.agent`, asked through `launch` itself).
