# Missing Workflow Dependencies

When the current task needs an unavailable skill, mod, plugin, CLI, or routed rule:

1. Report a stop in the fixed four-part form, in one short message (repeating already-granted permissions is forbidden: if the user has allowed this dependency earlier in the session, do not ask again — state it and continue):
   - **what blocks** — exact name (skill/mod/plugin/CLI/rule) and observed state; an `enabledPlugins` entry alone does not prove a plugin is installed or loaded; if status is uncertain, inspect the host's available skills/tools/injected instructions and plugin status;
   - **which step waits** — the requested task/roadmap-step it gates;
   - **how to fix** — one concrete command from the tables below, written in full runnable form (`node .claude/ai-dev-kit/plugins/kit/tools/kit/cli/main.mts …`; the kit does not put a `kit` binary in PATH); bash wrappers stay valid fallbacks;
   - **what continues meanwhile** — independent work that does not need the dependency.
2. Offer installation or repair with the applicable command below. Do not install merely because this rule was triggered; an explicit request to set up or update the kit already authorizes its installer.
3. Continue independent work. Keep the dependent step pending until the dependency is available or the user explicitly chooses to proceed without it. Do not silently substitute a workflow or claim a skipped step passed.
4. Explain any required session restart: installing a plugin does not necessarily load it into the current session.

## Claude Code

Run from the consuming project's root:

| Missing dependency | Offer this command |
|---|---|
| Superpowers, Plannotator plugin/skills or CLI | `bash .claude/ai-dev-kit/dependencies/install.sh` |
| `pr-flow`, `quick-actions`, or another kit mod | `node .claude/ai-dev-kit/plugins/kit/tools/kit/cli/main.mts install <mod-name>` — use the actual component id from the registry (`bash .claude/ai-dev-kit/mods/install-mods.sh <mod-name>` remains a valid wrapper) |
| The CLI of the configured sidecar agent (`codex` \| `claude` \| `opencode`) — used by `doc-review` and `sidecar-implement` | only the selected agent must be installed: `codex` — `npm install -g @openai/codex` + `codex login`; `claude` — Claude Code + login; `opencode` — OpenCode + `opencode auth login`. For the `local` profile also replace its `YOUR-…` placeholders in `.claude/dev-conventions.json` (or `.local`) and export `LOCAL_LLM_API_KEY` |
| `doc-review` or another kit-owned skill (`sidecar-implement`, …) — also missing sidecar defaults in `.claude/dev-conventions.json` | skill: below; defaults: `bash .claude/ai-dev-kit/defaults/install-dev-conventions.sh` |
| A kit-owned skill (skills are named `kit:<skill>` in Claude Code/Codex, bare `<skill>` in OpenCode) | `node .claude/ai-dev-kit/plugins/kit/tools/kit/cli/main.mts install kit` |
| Angular best practices (`angular-best-practices:angular-best-practices`) | `node .claude/ai-dev-kit/plugins/kit/tools/kit/cli/main.mts install angular-best-practices` |
| NestJS best practices (`nestjs-best-practices:nestjs-best-practices`) | `node .claude/ai-dev-kit/plugins/kit/tools/kit/cli/main.mts install nestjs-best-practices` |
| Kit plugins in Codex | `node .claude/ai-dev-kit/plugins/kit/tools/kit/cli/main.mts install --agents codex` |
| A routed rule or installer missing from an existing kit submodule | `git submodule update --init --remote .claude/ai-dev-kit`; regenerate the Codex block if already enabled |

If the kit itself is not installed, offer the README "Быстрый старт": `curl -fsSL https://raw.githubusercontent.com/SatanLittleHelper/ai-dev-kit/main/setup.sh | bash` for a fresh project; for a clone of an already-wired project, `git submodule update --init .claude/ai-dev-kit` then `node .claude/ai-dev-kit/plugins/kit/tools/kit/cli/main.mts setup`. If `claude` is missing, explain that Claude Code must be installed first. Never present the project installer as a Codex plugin installer.

For an intentionally disabled plugin, say it is disabled and ask once; installers preserve explicit `false` entries and the agent must not re-ask for the same plugin in the same session. For an installed but unloaded plugin, offer a restart instead of repeatedly reinstalling it.

## Codex and other hosts

Claude Code plugins and mods are host-specific. Do not claim they are available in Codex merely because the project has `.claude/settings.json`.

- Superpowers: offer installation through Codex's plugin catalog; see current official instructions at `https://github.com/obra/superpowers`.
- Plannotator: offer `curl -fsSL https://plannotator.ai/install.sh | bash` for host integrations, including Codex. Unlike the kit's minimal binary installation, this installer can configure detected agents; explain that scope before running it. Follow current official host instructions at `https://github.com/backnotprop/plannotator`.
- PR-flow in Codex: run `node .claude/ai-dev-kit/plugins/kit/tools/kit/cli/main.mts install --agents codex` (the wrapper `bash .claude/ai-dev-kit/mods/install-codex-plugins.sh kit` stays valid) and start a new session. The skill requires Node.js 24+ for validation. Trust the bundled hooks via `/hooks` if you want automatic checks of supported shell calls.
- `quick-actions` and other Claude-only mods require Claude Code. Offer the supported manual workflow in the current host when applicable.

For unknown dependencies, locate official installation instructions before suggesting a command; never invent repositories or flags.
