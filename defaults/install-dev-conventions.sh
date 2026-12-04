#!/usr/bin/env bash
# Idempotently adds the kit's default values (currently: the sidecar backend profiles `codex` and
# `local` in the `sidecar` block) to the current project's .claude/dev-conventions.json. Existing
# keys are never overwritten; only missing ones are added. No secrets are written — the `local`
# profile references the env var LOCAL_LLM_API_KEY by name; export it in your shell yourself. Its
# model and baseUrl are YOUR-… placeholders: replace them in .claude/dev-conventions.json, or put
# your own values in .claude/dev-conventions.local.json — personal overrides (and secrets) belong
# there and this script keeps that file out of git via the project's .gitignore. The installer
# never reads or writes dev-conventions.local.json itself.
#
# Usage: bash .claude/ai-dev-kit/defaults/install-dev-conventions.sh

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
git rev-parse --show-toplevel >/dev/null 2>&1 || { echo "Error: run this inside a git repository (project root)." >&2; exit 1; }
PROJECT_ROOT="$(git rev-parse --show-toplevel)"

command -v node >/dev/null 2>&1 || { echo "Error: node not found." >&2; exit 1; }
[ -f "$SCRIPT_DIR/dev-conventions.defaults.json" ] || { echo "Error: $SCRIPT_DIR/dev-conventions.defaults.json not found." >&2; exit 1; }

node "$SCRIPT_DIR/merge-dev-conventions.cjs" \
  "$SCRIPT_DIR/dev-conventions.defaults.json" \
  "$PROJECT_ROOT/.claude/dev-conventions.json"

# Personal overrides (incl. secrets) belong in dev-conventions.local.json — keep them out of git.
LOCAL_ENTRY='.claude/dev-conventions.local.json'
GI="$PROJECT_ROOT/.gitignore"
if ! grep -qxF "$LOCAL_ENTRY" "$GI" 2>/dev/null; then
  # Append on its own line even when the last line of a pre-existing .gitignore has no trailing newline.
  if [ -s "$GI" ] && [ -n "$(tail -c1 "$GI")" ]; then printf '\n' >> "$GI"; fi
  printf '%s\n' "$LOCAL_ENTRY" >> "$GI"
fi
