#!/usr/bin/env bash
# Removes the retired commit-rules PreToolUse hook (enforce-commit-rules.js) from the project's
# .claude/settings.json: the check now lives in the pr-flow core, which every agent runs. The script
# keeps its name because install, update and older bootstraps call it.
#
# Usage: bash .claude/ai-dev-kit/rules/hooks/install-hook.sh

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
git rev-parse --show-toplevel >/dev/null 2>&1 || { echo "Error: run this inside a git repository (project root)." >&2; exit 1; }
SETTINGS_FILE="$(git rev-parse --show-toplevel)/.claude/settings.json"
[ -f "$SETTINGS_FILE" ] || exit 0

node "$SCRIPT_DIR/merge-settings.js" "$SETTINGS_FILE" unused "enforce-commit-rules.js" --remove
