#!/usr/bin/env bash
# One-command bootstrap: checks the environment, adds the ai-dev-kit submodule and hands
# control to the kit's install orchestrator.
#
#   curl -fsSL https://raw.githubusercontent.com/SatanLittleHelper/ai-dev-kit/main/setup.sh | bash
#
# All installation steps — submodule.recurse, legacy-skills migration, plugin enabling
# machine effects (install-mods.sh / install-codex-plugins.sh / dependencies/install.sh,
# stack plugins detected from package.json), defaults into dev-conventions, the pre-push
# git hook, and the managed agent files written by the adapters as the single last writer —
# live in `kit install`:
#
#   node .claude/ai-dev-kit/plugins/kit/tools/kit/cli/main.mts install [--agents <list>] [--text]
#
# The command tree and exit codes are documented in registry/README.md. Flags given to this
# script (--agents, --text) are forwarded to `install`. Without a controlling terminal an
# unresolved agent choice exits with code 2 instead of guessing; `install` asks over /dev/tty
# itself (no questions here). Safe to re-run: every step is idempotent.
# AI_DEV_KIT_REPO / AI_DEV_KIT_SUBMODULE_URL override the source (for testing a not-yet-pushed kit).

set -euo pipefail

REPO="${AI_DEV_KIT_REPO:-SatanLittleHelper/ai-dev-kit}"
SUBMODULE_URL="${AI_DEV_KIT_SUBMODULE_URL:-git@github.com:${REPO}.git}"
SUBMODULE_PATH=".claude/ai-dev-kit"
# Plugins from .claude-plugin/marketplace.json enabled in every project: the kit's skills (kit) and
# the mods. The list is generated and validated against registry/components.json (`kit generate`,
# `registry validate`); `install` takes plugin names from the marketplace manifest of the submodule.
# Обновляется командой kit generate из registry/components.json.
BASE_PLUGINS=(kit quick-actions pr-flow)
# Files that a submodule pinned before the kit CLI (or the current installers) does not have yet.
REQUIRED_KIT_FILES=(plugins/kit/tools/kit/cli/main.mts plugins/kit/tools/kit/src mods/install-mods.sh mods/install-codex-plugins.sh mods/install-opencode.sh mods/merge-opencode-config.js mods/migrate-legacy-skills.sh rules/hooks/remove-commit-rules.sh rules/hooks/install-kit-sync.sh rules/hooks/kit-sync.js rules/hooks/install-flow-guard.sh rules/hooks/install-pre-push.sh dependencies/install.sh defaults/install-dev-conventions.sh)

log() { echo "-- $*"; }
die() { echo "Error: $*" >&2; exit 1; }

# Everything runs inside main() so bash parses the whole script before executing it: under
# `curl | bash` stdin is the script itself, and any child command reading stdin would otherwise
# swallow the unread rest of it. install reads interactive answers from /dev/tty, not stdin.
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

# 2b. An already-added submodule can pin a commit from before the kit CLI or the current installers
# existed; setup never moves it otherwise, so bring it up to date once if any required file is
# missing (the pointer change shows in git status to be committed).
for F in "${REQUIRED_KIT_FILES[@]}"; do
  if [ ! -f "$SUBMODULE_PATH/$F" ] && [ ! -d "$SUBMODULE_PATH/$F" ]; then
    log "$SUBMODULE_PATH predates the kit CLI/installers ($F missing), updating the submodule to the latest ai-dev-kit (commit the pointer change afterwards)"
    git submodule update --init --remote "$SUBMODULE_PATH"
    break
  fi
done
for F in "${REQUIRED_KIT_FILES[@]}"; do
  [ -f "$SUBMODULE_PATH/$F" ] || [ -d "$SUBMODULE_PATH/$F" ] || die "$F not found in $SUBMODULE_PATH even after updating it — check the submodule's remote."
done

# 3. Installation itself belongs to the kit CLI: exit codes 0/1/2 of `install` propagate as the
# bootstrap's exit code, so the bootstrap result equals a direct `kit install`.
node "$SUBMODULE_PATH/plugins/kit/tools/kit/cli/main.mts" install "$@"
}

main "$@"
