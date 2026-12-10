#!/usr/bin/env bash
# Removes the retired commit-rules PreToolUse hook (enforce-commit-rules.js) from the project's
# .claude/settings.json: the check lives in the pr-flow core, which every agent runs, and the
# stub script is gone. Consumer projects registered the old hook before the move — this script
# sweeps those entries on install/update until the field has recycled through.
#
# Usage: bash .claude/ai-dev-kit/rules/hooks/remove-commit-rules.sh

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
git rev-parse --show-toplevel >/dev/null 2>&1 || { echo "Error: run this inside a git repository (project root)." >&2; exit 1; }
SETTINGS_FILE="$(git rev-parse --show-toplevel)/.claude/settings.json"
[ -f "$SETTINGS_FILE" ] || exit 0

node "$SCRIPT_DIR/merge-settings.js" "$SETTINGS_FILE" unused "enforce-commit-rules.js" --remove
