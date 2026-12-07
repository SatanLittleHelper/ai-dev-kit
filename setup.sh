#!/usr/bin/env bash
# One-command setup: wires this repository (rules + plugins) into the current project.
#
#   curl -fsSL https://raw.githubusercontent.com/SatanLittleHelper/ai-dev-kit/main/setup.sh | bash
#
# Safe to re-run: every step is skipped if already done.
# AI_DEV_KIT_REPO / AI_DEV_KIT_SUBMODULE_URL override the source (for testing a not-yet-pushed kit).

set -euo pipefail

REPO="${AI_DEV_KIT_REPO:-SatanLittleHelper/ai-dev-kit}"
SUBMODULE_URL="${AI_DEV_KIT_SUBMODULE_URL:-git@github.com:${REPO}.git}"
SUBMODULE_PATH=".claude/ai-dev-kit"
IMPORT_LINE="@${SUBMODULE_PATH}/rules/RULES.md"
# Обновляется командой kit generate из registry/components.json. Сверяется гейтом parity-setup
# (`kit registry validate`): строка обязана остаться в однострочной форме. Сама установка больше
# здесь не перечисляет компоненты — после подключения submodule всё доставляет `kit install`
# (реестр + адаптеры), включая стековые плагины (детект по package.json живёт в kit CLI).
BASE_PLUGINS=(kit quick-actions pr-flow)

log() { echo "-- $*"; }
die() { echo "Error: $*" >&2; exit 1; }

# Everything runs inside main() so bash parses the whole script before executing it: under
# `curl | bash` stdin is the script itself, and any child command reading stdin would otherwise
# swallow the unread rest of it.
main() {
echo "==> ai-dev-kit setup"

# 1. Environment checks
command -v git >/dev/null 2>&1 || die "git not found."
git rev-parse --show-toplevel >/dev/null 2>&1 || die "run this inside a git repository (project root)."
cd "$(git rev-parse --show-toplevel)"
command -v node >/dev/null 2>&1 || die "node not found — install Node.js first."

# 2. Submodule
if [ -d "$SUBMODULE_PATH" ]; then
  log "$SUBMODULE_PATH already exists, skipping submodule add"
else
  log "adding submodule: $SUBMODULE_PATH"
  git submodule add "$SUBMODULE_URL" "$SUBMODULE_PATH"
fi

# 2b. Auto-update the submodule on checkout/pull, so rule fixes actually reach the working
# tree instead of sitting unpulled at a stale pinned commit. Local repo config only (.git/config,
# not committed) — each clone/dev needs to run this setup once for it to take effect for them.
if [ "$(git config --get submodule.recurse 2>/dev/null || true)" = "true" ]; then
  log "submodule.recurse already enabled, skipping"
else
  log "enabling submodule.recurse (git config, local to this clone)"
  git config submodule.recurse true
fi

# 2c. An already-added submodule can pin a commit from before the kit CLI existed; setup never
# moves it otherwise, so bring it up to date once if the CLI is missing (the pointer change shows
# in git status to be committed).
KIT_CLI="$SUBMODULE_PATH/plugins/kit/tools/kit/cli/main.mts"
if [ ! -f "$KIT_CLI" ]; then
  log "$SUBMODULE_PATH predates the kit CLI, updating the submodule to the latest ai-dev-kit (commit the pointer change afterwards)"
  git submodule update --init --remote "$SUBMODULE_PATH"
fi
[ -f "$KIT_CLI" ] || die "kit CLI ($KIT_CLI) not found even after updating the submodule — check the submodule's remote."

# 3. CLAUDE.md wiring
if [ ! -f CLAUDE.md ]; then
  log "creating CLAUDE.md"
  touch CLAUDE.md
fi
if grep -qF "$IMPORT_LINE" CLAUDE.md 2>/dev/null; then
  log "CLAUDE.md already imports rules/RULES.md, skipping"
else
  {
    echo ""
    echo "$IMPORT_LINE"
  } >> CLAUDE.md
  log "added '$IMPORT_LINE' to CLAUDE.md"
fi

# 3b. (Everything below this line is delegated to the kit CLI: hooks, plugins, dependencies,
# dev-conventions defaults and the legacy-skills cleanup are installed by `kit install --bootstrap`.)

# 4. Agents — the kit CLI delivers the per-agent channels (adapters); these tty questions only
# decide which agents get installed. Without a TTY only Claude Code is enabled (as before), the
# hint below names the command that adds the others later.
AGENTS="claude"

CODEX_ANSWER="n"
if [ -r /dev/tty ]; then
  read -r -p "Add Codex support (AGENTS.md from the always-on rules + kit plugins for Codex)? [y/N] " CODEX_ANSWER < /dev/tty || CODEX_ANSWER="n"
else
  log "no TTY available to ask about Codex support — skipping; run 'bash $SUBMODULE_PATH/mods/install-codex-plugins.sh kit' later if you want it"
fi
case "$CODEX_ANSWER" in
  [Yy]*) AGENTS="$AGENTS,codex" ;;
  *) log "skipping Codex — rerun 'bash $SUBMODULE_PATH/mods/install-codex-plugins.sh kit' anytime to add it later" ;;
esac

OPENCODE_ANSWER="n"
if [ -r /dev/tty ]; then
  read -r -p "Add OpenCode support (AGENTS.md + kit skills source + /pr-dashboard and /roadmap commands + pr-flow plugin that guards commits and PRs)? [y/N] " OPENCODE_ANSWER < /dev/tty || OPENCODE_ANSWER="n"
else
  log "no TTY to ask about OpenCode support — skipping; run 'bash $SUBMODULE_PATH/mods/install-opencode.sh' later if you want it"
fi
case "$OPENCODE_ANSWER" in
  [Yy]*) AGENTS="$AGENTS,opencode" ;;
  *) log "skipping OpenCode — rerun 'bash $SUBMODULE_PATH/mods/install-opencode.sh' anytime (TUI buttons come by default; --no-buttons to skip them)" ;;
esac

# 5. Install: components from the registry via adapters (BASE_PLUGINS above lists the same base
# set for the parity gate), bootstrap steps (commit-rules/kit-sync/flow-guard/pre-push hooks,
# dependencies, dev-conventions defaults, legacy-skills cleanup) and stack best-practices
# (Angular/NestJS detected from package.json) — all inside the kit CLI.
log "installing ai-dev-kit for agents: $AGENTS"
# Путь — литерал: гейт parity-setup (`kit registry validate`) сверяет наличие вызова по строке.
# Частичный успех (код 1) гасится: curl|bash не обрывается на середине, отчёт виден выше; код 2 (setup невозможен) роняет как раньше.
node "$SUBMODULE_PATH/plugins/kit/tools/kit/cli/main.mts" install --bootstrap --agents "$AGENTS" || { rc=$?; if [ "$rc" -eq 1 ]; then log "установка завершилась с ошибками — см. отчёт выше; диагностика: kit doctor"; else exit "$rc"; fi }

echo "==> Done. Review 'git status' and commit when you're ready — nothing was committed automatically."
echo "    Restart Claude Code to load the plugins. Updates arrive on their own (autoUpdate); the kit-sync hook warns if something lags."
}

main "$@"
