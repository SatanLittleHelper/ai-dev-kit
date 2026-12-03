#!/usr/bin/env bash
# Registers ai-dev-kit for OpenCode in the current project:
#   1. generates/flattens the always-on rules into AGENTS.md (OpenCode reads AGENTS.md,
#      not the @import chain — same reason as Codex; build-agents-md.sh is idempotent);
#   2. adds the kit skills source, the /pr-dashboard and /roadmap commands, and (with
#      --buttons) the TUI buttons plugin to the project's opencode.jsonc (missing keys only).
#
# Usage: bash .claude/ai-dev-kit/mods/install-opencode.sh [--buttons]
# --buttons is opt-in: the OpenCode TUI plugin is not verified in a headless/cloud session
# and loads at OpenCode startup, so enable it only after a live test in a real TUI.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
git rev-parse --show-toplevel >/dev/null 2>&1 || { echo "Error: run this inside a git repository (project root)." >&2; exit 1; }
PROJECT_ROOT="$(git rev-parse --show-toplevel)"
# `node -e` puts the first user argument in process.argv[1] (no script path), like the
# other kit installers.
KIT_REL="$(node -e 'const p=require("path");const r=process.argv[1],k=process.argv[2];console.log(p.relative(r,k).split(p.sep).join("/"))' "$PROJECT_ROOT" "$SCRIPT_DIR/..")"

BUTTONS=0
for A in "$@"; do [ "$A" = "--buttons" ] && BUTTONS=1; done

# 1. AGENTS.md — OpenCode/Codex читают плоский AGENTS.md, а не @import-цепочку.
# build-agents-md.sh идемпотентен: создаёт или заменяет только свой маркированный блок.
echo "-- generating AGENTS.md from the always-on rules"
bash "$SCRIPT_DIR/../rules/build-agents-md.sh"

# 2. opencode.jsonc — skills source + commands (+ optional buttons plugin), missing keys only.
ARGS=("$PROJECT_ROOT/opencode.jsonc" "--kit-path" "$KIT_REL")
[ "$BUTTONS" -eq 1 ] && ARGS+=("--buttons")
node "$SCRIPT_DIR/merge-opencode-config.js" "${ARGS[@]}"

echo "OpenCode настроен. Перезапуск не нужен — конфиг перечитывается на лету (можно /reload)."
# Не `[ ] && echo`: ложная проверка последней строкой делает код выхода 1 при успехе.
if [ "$BUTTONS" -eq 1 ]; then
  echo "Кнопки подключены (--buttons): проверь их в реальном TUI; при проблемах убери запись из opencode.jsonc → plugins."
fi
