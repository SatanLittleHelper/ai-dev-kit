#!/usr/bin/env bash
# Thin delegate to `kit install` (C2): enables the given ai-dev-kit plugins for Codex in the
# project's .codex/config.toml and installs them via the codex CLI when it is on PATH. The machine
# reproduces the previous behavior: marketplace-list guard before `marketplace add`, per-plugin
# `codex plugin add <plugin>@ai-dev-kit` with the `marketplace upgrade` retry for pr-flow, and the
# .codex/hooks.json entry (adapter artifact, formerly install-kit-sync.sh --codex).
# The kit⇒pr-flow coupling stays HERE (the codex adapter does not derive pr-flow from kit).
#
# Usage: bash .claude/ai-dev-kit/mods/install-codex-plugins.sh <plugin>...

set -euo pipefail

[ "$#" -gt 0 ] || { echo "Usage: install-codex-plugins.sh <plugin>..." >&2; exit 1; }

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
git rev-parse --show-toplevel >/dev/null 2>&1 || { echo "Error: run this inside a git repository (project root)." >&2; exit 1; }

NAMES=("$@")
HAS_KIT=0
HAS_PRFLOW=0
for PLUGIN in "${NAMES[@]}"; do
  case "$PLUGIN" in
    kit) HAS_KIT=1 ;;
    pr-flow) HAS_PRFLOW=1 ;;
  esac
done
if [ "$HAS_KIT" -eq 1 ] && [ "$HAS_PRFLOW" -eq 0 ]; then
  NAMES+=(pr-flow)
fi

exec node "$SCRIPT_DIR/../plugins/kit/tools/kit/cli/main.mts" install "${NAMES[@]}" --agents codex
