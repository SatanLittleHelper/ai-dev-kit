# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this repository is

Personal dev-conventions repo (`ai-dev-kit`), consumed by other projects three different ways:

- `plugins/kit/` — the `kit` plugin: actual skills (`plugins/kit/skills/<name>/SKILL.md` + `references/`), delivered by the marketplace `ai-dev-kit` for Claude Code (`.claude-plugin/marketplace.json`) and Codex (`.agents/plugins/marketplace.json`); skills are named `kit:<name>`. No `version` anywhere: updates follow the commit SHA. OpenCode gets the same skills by pointing `opencode.jsonc` `skills` at `plugins/kit/skills` (skill IDs are the bare folder names there, no `kit:` prefix) — wired by `mods/install-opencode.sh`, which also registers the `mods/pr-flow-opencode` plugin; the cross-agent ID convention lives in `rules/core.md` → "Skill IDs across agents".
- `rules/` — plain markdown, NOT skills, wired into a consuming project by adding it as a git submodule and importing one file from the project's own `CLAUDE.md`.
- `mods/` — Claude Code plugins with UI and hooks (TypeScript), listed in `.claude-plugin/marketplace.json`; `setup.sh` enables them in a consuming project's `.claude/settings.json` via `mods/install-mods.sh`.
- `defaults/` — kit-provided default values merged into a consuming project's `.claude/dev-conventions.json` (missing keys only, never overwriting, never secrets) by `defaults/install-dev-conventions.sh`, which `setup.sh` and the `update-ai-dev-kit` skill both call; currently the `sidecar` backend profiles `codex` and `local`. A project's personal overrides go in `.claude/dev-conventions.local.json` (gitignored; wins per key, merged recursively).
- `plugins/kit/tools/` — TypeScript tools with a CLI that skills call; the source of each tool lives inside the `kit` plugin (no dependencies in the repo; Node 24 runs the `.mts` files directly). A skill calls a tool in place: `node <base>/../../tools/<name>/cli/main.mts`, where `<base>` is its «Base directory for this skill». Currently `flow/` (state machine and CLI of the task flow: stage order, `tmp/flow/<id>.json` state, transition timestamps and commands including `start`, `status`, `statusline`, `skip`, `time`, `forget`; no dependencies), `forgejo/` (Forgejo/Gitea API and CLI for the `forgejo-pr-dashboard`, `forgejo-pr-feedback` skills), `sidecar/` (a shared CLI for the `doc-review` and `sidecar-implement` skills: the `review` and `implement` groups drive the configured sidecar agent — `codex`/`claude`/`opencode` — with profile resolution from the `sidecar` dev-conventions block, checkpoint/resume state and a `hint` error envelope; no dependencies) and `jira/` (Playwright CLI `login` / `status` / `create` / `get` / `comment` / `edit` / `transition` and file-only `draft split|lint` for `jira-writer`; `playwright-core` is installed at runtime into `~/.config/ai-dev-kit/jira/`, in the repo it is only a dev-dependency for the tests). The shared `pr-flow/` core and the cross-tool `shared/` (single dev-conventions deep-merge imported by forgejo/jira/sidecar) also live here. `shared/activity.mts` — метки активности для списания времени (`~/.config/ai-dev-kit/activity/`), их ставят CLI `jira`, `flow` и `forgejo`. Хуки PR-flow для Claude Code и Codex лежат в `plugins/kit/hooks/` и используют ядро и Forgejo CLI из кита. Генерируется один файл `plugins/kit/skills/pr-flow/SKILL.md`. OpenCode подключает `mods/pr-flow-opencode` и использует то же ядро.
- `plugins/kit/tools/nest-scaffold/` — CLI of the `scaffolding-nestjs-app` skill (`detect`, `create`): environment detection, the official Nest/Nx generator, baseline dependencies and files, and the author's conventions (logger, API response, ESLint, Vitest, hooks, Docker, docs); existing configs are never overwritten, they come back in `manual`. Node 24, no dependencies; the generated apps' templates are in its `templates/`.
- `plugins/kit/tools/roadmap/` — roadmap CLI (`validate`, `init`, `estimate`, `status`, `pick`, `launch`, `close`, `mark`, `finish`, and the batch-planning `queue`). Node 24, no dependencies.
- `plugins/kit/tools/changes/` — `scope`: the comparison base and the changed files of the current branch, for `simplify` and `test-run`. Node 24, no dependencies.
- `configs/smoke.mjs` — проверка, что в каждом спеке из `testing.smoke.specs` есть тест с тегом `@smoke`; копируется в `.shared-rules/` проекта вместе с конфигами линтера, её вызывают блок pre-push и CI проекта без submodule. Node 24, без зависимостей.
- `plugins/kit/tools/test-run/` — deterministic part of `testing-changes` (`preflight`, `inspect`, `start`, `stop`, `browser-check`, `summary`, `cleanup`). Node 24, no dependencies; macOS and Linux.
- `plugins/kit/tools/split-pr/` — splits an uncommitted diff into a stacked chain of blocks for `splitting-pr` (`init`, `plan`, `approve`, `commit`, `reviewed`, `record-pr`, `status`). Node 24, no dependencies.
- `plugins/kit/tools/pages/` — CLI of the `reading-external-pages` skill (`search`, `fetch`, `read`, `outline`, `list`, `clean`): Confluence keyword search with a compact JSON answer; saves a large Confluence or web page to `tmp/pages/`, returns only an outline and reads pieces under hard size limits; the Confluence token comes from `CONFLUENCE_PERSONAL_TOKEN`. Node 24, no dependencies.

- `plugins/kit/tools/figma/` — CLI навыка `reading-figma`: макеты Figma через REST API с кэшем в `tmp/figma/` основного чекаута; токен из `FIGMA_TOKEN`. Node 24, без зависимостей.

There is no application build or lint step here — the repo is markdown content, bash and Node scripts (`setup.sh`, `rules/build-agents-md.sh`, `rules/hooks/*`, `mods/*.sh`, `mods/*.js`, `defaults/install-dev-conventions.sh`) and the mods in `mods/`. The scripts have tests (`node --test`, see Commands). A Claude Code plugin's hook tests run with `claude plugin test <dir>` (`plugins/kit`, `mods/quick-actions`); validate with `claude plugin validate <dir>` and `claude plugin validate .` (marketplace). The OpenCode mods are covered by `mods/*.test.mjs`. A new test file or plugin must be added to `.github/workflows/test.yml`, otherwise `tests/ci-coverage.test.mjs` fails.

## Architecture: rules vs skills

- `rules/RULES.md` is the single always-on entry point: a consuming project imports it once (`@.claude/ai-dev-kit/rules/RULES.md`), which recursively pulls in the compact `core.md`, `orchestrator.md`, and universal TypeScript/workflow rules via `@import`.
- `rules/orchestrator.md` is the routing table: for a given situation it says which always-on rule already applies (no action needed) vs. which on-demand file or skill needs a deliberate `Read`/invocation.
- **`@import` only resolves inside the always-on chain starting at `RULES.md`** — i.e. when a project's `CLAUDE.md` first loads. A file reached later via `Read` mid-session (any on-demand file — `rules/angular/*`, `rules/nestjs/*`, `rules/skills/executing-plans.md`, etc.) does NOT expand `@` references inside itself; they stay literal text. `rules/angular/index.md` and `rules/nestjs/index.md` are lookup tables meant for `Read`, not `@import` aggregators — reading the index does not pull in the files it lists.
- Critical behavior keeps a short always-on guardrail in `rules/core.md`; the detailed rule is read immediately before the corresponding action (for example, `git-and-commits.md` before a commit).
- `.claude/dev-conventions.json` in a *consuming* project stores small per-project values routed rules need (`ticketPrefix` for commit message prefixes, `testing` for `testing-changes`, `sidecar` for the backend agent and model profiles of `sidecar-implement` and `doc-review`, overridable per-person in the gitignored `.claude/dev-conventions.local.json`) — read via `rules/orchestrator.md`'s "Project config" section, never guessed or invented.
- Any rule/skill that produces a markdown artifact (design spec, plan, roadmap, issue draft) must save it to the target path only after Plannotator `approved`, never write the real file first and validate after — see `rules/core.md` and `rules/skills/document-approval.md` (approval without native Plan Mode).

## Commands

`generate --check` выполняется в обязательной проверке PR (тест `generate.test.mts`). После изменения шаблона `plugins/kit/tools/pr-flow/src/instructions.ts` выполните `node plugins/kit/tools/kit/cli/main.mts generate`. Если прежняя инструкция настроила `core.hooksPath` на `.githooks`, сбросьте это значение командой `[ "$(git config --get core.hooksPath)" = ".githooks" ] && git config --unset core.hooksPath`.

Set up a consuming project (idempotent, safe to rerun; adds the submodule, wires `CLAUDE.md`, registers the flow-guard and kit-sync hooks, removes old `npx skills` copies, enables the kit plugins — skills, mods and stack-detected best-practices — with `autoUpdate`, and optionally sets up Codex):
```bash
curl -fsSL https://raw.githubusercontent.com/SatanLittleHelper/ai-dev-kit/main/setup.sh | bash
```

Regenerate a consuming project's Codex `AGENTS.md` block from the current always-on rules chain (only needed for projects that opted into Codex support):
```bash
bash .claude/ai-dev-kit/rules/build-agents-md.sh
```

Check the plugin layout and marketplaces, and run the tests of the kit's scripts (the per-tool groups are listed below):
```bash
npm install --prefix tests/fixtures/lint-consumer --no-package-lock
node --test 'tests/*.test.mjs' 'mods/*.test.mjs' 'rules/hooks/*.test.mjs' 'defaults/*.test.cjs' 'dependencies/*.test.cjs'
node --test 'plugins/kit/tools/kit/test/*.test.mts' 'plugins/kit/tools/sidecar/test/*.test.mts'
node plugins/kit/tools/kit/cli/main.mts registry validate
claude plugin validate . && claude plugin validate plugins/kit && claude plugin validate mods/quick-actions
claude plugin test plugins/kit && claude plugin test mods/quick-actions
```

Тесты Forgejo и PR-flow. После изменения `plugins/kit/tools/pr-flow/src/instructions.ts` выполните `generate`.
```bash
node --test 'plugins/kit/tools/forgejo/test/*.test.mts'
node --test 'plugins/kit/tools/pr-flow/test/*.test.mts'
node plugins/kit/tools/kit/cli/main.mts generate
```

Run the tests of the Jira tool (needs Google Chrome and a one-time `npm install --prefix plugins/kit/tools/jira`); `create --dry-run` fills the form in a visible window without saving, for checking the scenario against a real Jira:
```bash
npm install --prefix plugins/kit/tools/jira
node --test 'plugins/kit/tools/jira/test/*.test.mts'
```

Run the tests of the flow tool (task-flow stage state machine; no dependencies, Node 24):
```bash
node --test 'plugins/kit/tools/flow/test/*.test.mts'
```

Run the tests of the nest-scaffold tool (external generators are faked, no network):
```bash
node --test 'plugins/kit/tools/nest-scaffold/test/*.test.mts'
```

Run the tests of the roadmap tool:
```bash
node --test 'plugins/kit/tools/roadmap/test/*.test.mts'
```

Run the tests of the changes and test-run tools (test-run starts real child processes and local ports):
```bash
node --test 'plugins/kit/tools/changes/test/*.test.mts' 'plugins/kit/tools/test-run/test/*.test.mts'
```

Run the tests of the split-pr tool:
```bash
node --test 'plugins/kit/tools/split-pr/test/*.test.mts'
```

Run the tests of the pages tool (a local HTTP server on `127.0.0.1` and real git are used):
```bash
node --test 'plugins/kit/tools/pages/test/*.test.mts'
```

Run the tests of the figma tool (HTTP is faked):
```bash
node --test 'plugins/kit/tools/figma/test/*.test.mts'
```

## Project rules

- Every solution must work in all supported agents: Claude Code, Codex and OpenCode. A change of agent behavior (hook, guard, command, rule, skill delivery) is not done until each of the three gets it through the kit's own delivery (`plugins/kit/tools/kit/src/adapters/`, the installers, `registry/components.json`) — a mechanism only one agent reads (such as a `hooks/` folder inside a plugin) is not enough. Verify each agent separately; if one cannot be supported or verified, say so to the user before calling the work done.
- Guards (hooks and command checks) are listed in `registry/guards.json` with how each agent gets them; `kit registry validate` fails on a hook that an adapter registers but the table does not list. The commit-message check lives in the PR-flow core (`tools/pr-flow/src/commit.ts`), not in a hook; OpenCode gets the flow guard and kit-sync from `mods/flow-guard-opencode`.
- A new skill is just a folder in `plugins/kit/skills/` with a `SKILL.md` whose `name` equals the folder name (`tests/layout.test.mjs` checks it); there is nothing to register in `setup.sh`, the skill reaches the `kit` plugin by itself.
- When adding a new mod under `mods/`, add a registry entry (`registry/components.json`) — `.claude-plugin/marketplace.json` (entry `name` equal to the mod's `plugin.json` name), `.agents/plugins/marketplace.json`, `opencode.jsonc` and the `BASE_PLUGINS` line in `setup.sh` are generated by `kit generate` and guarded by the parity gate (`kit registry validate`); do not hand-edit them. Never set `version` in a plugin manifest or marketplace entry: it freezes updates until the string changes.
- Entries that Codex must see (`.agents/plugins/marketplace.json`, external entries in `.claude-plugin/marketplace.json`) use `./path`, `url` or `git-subdir` sources — never `github`, which Codex skips (`tests/layout.test.mjs` checks it). External plugins are pinned by full `sha`; bumping it is a deliberate change.
- Deterministic parts of a skill move into a tool CLI following `plugins/kit/tools/CONVENTIONS.md`.
- Every tool lives in `plugins/kit/tools/<name>/` and skills call it in place (`node <base>/../../tools/<name>/cli/main.mts`). Keep tools out of a skill's `scripts/` directory. Команда `node plugins/kit/tools/kit/cli/main.mts generate` собирает `plugins/kit/skills/pr-flow/SKILL.md` из шаблона инструкций. Соответствие проверяет `plugins/kit/tools/kit/test/copies.test.mts`.
