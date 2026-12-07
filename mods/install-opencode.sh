#!/usr/bin/env bash
# Registers ai-dev-kit for OpenCode in the current project:
#   1. generates/flattens the always-on rules into AGENTS.md (OpenCode reads AGENTS.md,
#      not the @import chain — same reason as Codex; build-agents-md.sh is idempotent);
#   2. adds the kit skills source, the /pr-dashboard and /roadmap commands, pr-flow
#      and the optional TUI buttons plugin to the project's opencode.jsonc (missing keys only).
#
# Usage: bash .claude/ai-dev-kit/mods/install-opencode.sh [--no-buttons]
# The buttons plugin is on by default; --no-buttons skips it. The TUI plugin loads at
# OpenCode startup and is not verified in a headless/cloud session — if it misbehaves in
# a real TUI, remove its entry from opencode.jsonc → plugins or rerun with --no-buttons.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
git rev-parse --show-toplevel >/dev/null 2>&1 || { echo "Error: run this inside a git repository (project root)." >&2; exit 1; }
PROJECT_ROOT="$(git rev-parse --show-toplevel)"
# `node -e` puts the first user argument in process.argv[1] (no script path), like the
# other kit installers.
KIT_REL="$(node -e 'const p=require("path");const {realpathSync}=require("fs");const [root,kit]=process.argv.slice(1).map(path=>realpathSync(path));console.log(p.relative(root,kit).split(p.sep).join("/"))' "$PROJECT_ROOT" "$SCRIPT_DIR/..")"

BUTTONS=1
for A in "$@"; do [ "$A" = "--no-buttons" ] && BUTTONS=0; done

# 1. AGENTS.md — OpenCode/Codex читают плоский AGENTS.md, а не @import-цепочку.
# build-agents-md.sh идемпотентен: создаёт или заменяет только свой маркированный блок.
echo "-- generating AGENTS.md from the always-on rules"
bash "$SCRIPT_DIR/../rules/build-agents-md.sh"

# 2. opencode.jsonc — skills source + commands + pr-flow + кнопки (кроме --no-buttons),
# missing keys only.
ARGS=("$PROJECT_ROOT/opencode.jsonc" "--kit-path" "$KIT_REL")
[ "$BUTTONS" -eq 1 ] && ARGS+=("--buttons")
node "$SCRIPT_DIR/merge-opencode-config.js" "${ARGS[@]}"

echo "OpenCode настроен. Перезапуск не нужен — конфиг перечитывается на лету (можно /reload)."
# Не `[ ] && echo`: ложная проверка последней строкой делает код выхода 1 при успехе.
if [ "$BUTTONS" -eq 1 ]; then
  echo "Кнопки подключены (по умолчанию; отключение — --no-buttons): проверь их в реальном TUI; при проблемах убери запись из opencode.jsonc → plugins."
fi
