#!/usr/bin/env bash
# Thin delegate to `kit install` (C2): registers ai-dev-kit for OpenCode in the current project:
# AGENTS.md block + skills sources, /pr-dashboard and /roadmap commands, pr-flow plugin and the
# optional TUI buttons plugin — all produced by the opencode adapter's artifacts. No bootstrap
# steps (hooks/dependencies/defaults) run: the effect is identical to the previous wrapper.
#
# Usage: bash .claude/ai-dev-kit/mods/install-opencode.sh [--no-buttons]
# A leading path argument (the old project-root positional) is accepted and ignored for
# compatibility. The buttons plugin is on by default; --no-buttons skips it. If it misbehaves in
# a real TUI, rerun with --no-buttons (or remove its entry from opencode.jsonc → plugins).

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
git rev-parse --show-toplevel >/dev/null 2>&1 || { echo "Error: run this inside a git repository (project root)." >&2; exit 1; }

ARGS=()
for A in "$@"; do
  case "$A" in
    --*) ARGS+=("$A") ;;
    *) ;; # старый позиционный [путь] — принимаем и игнорируем (совместимость)
  esac
done

exec node "$SCRIPT_DIR/../plugins/kit/tools/kit/cli/main.mts" install --agents opencode ${ARGS[@]+"${ARGS[@]}"}
