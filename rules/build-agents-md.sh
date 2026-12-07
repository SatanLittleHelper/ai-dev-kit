#!/usr/bin/env bash
# Regenerates the ai-dev-kit block inside the current project's AGENTS.md from the
# ordered rule imports in registry/components.json plus Codex-only adaptations.
#
# Why this exists: Codex (and other agents reading AGENTS.md) don't reliably expand
# `@file.md` references the way Claude Code expands `@import` in CLAUDE.md — verified
# empirically: Codex read AGENTS.md's `@rules/marker.md` line as literal text and only
# picked up the referenced file's content because the model chose, on its own, to also
# read that file — not because AGENTS.md loading auto-expands it. So instead of mirroring
# rules/RULES.md's @import lines into AGENTS.md, this script inlines the real content.
#
# Usage: bash .claude/ai-dev-kit/rules/build-agents-md.sh
# Safe to re-run — replaces only the marked block below, leaves the rest of AGENTS.md
# (and everything outside the block) untouched.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REGISTRY="$SCRIPT_DIR/../registry/components.json"
CODEX_MD="$SCRIPT_DIR/codex.md"
START_MARKER="<!-- ai-dev-kit:rules:start (auto-generated, do not edit — regenerate via .claude/ai-dev-kit/rules/build-agents-md.sh) -->"
END_MARKER="<!-- ai-dev-kit:rules:end -->"

RULE_IMPORTS="$(node - "$REGISTRY" <<'JS'
const { readFileSync } = require('fs');
const { components } = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const imports = components.find(entry => entry.id === 'rule:RULES')?.imports;
if (!Array.isArray(imports) || imports.some(path =>
  typeof path !== 'string' || !/^(?:[\w-]+\/)*[\w-]+\.md$/.test(path))) {
  throw new Error('В реестре ожидается список относительных путей rule:RULES.imports');
}
process.stdout.write(imports.join('\n'));
JS
)"
[ -f "$CODEX_MD" ] || { echo "Error: $CODEX_MD not found." >&2; exit 1; }
git rev-parse --show-toplevel >/dev/null 2>&1 || { echo "Error: run this inside a git repository (project root)." >&2; exit 1; }

PROJECT_ROOT="$(git rev-parse --show-toplevel)"
AGENTS_MD="$PROJECT_ROOT/AGENTS.md"

BLOCK_FILE="$(mktemp)"
trap 'rm -f "$BLOCK_FILE"' EXIT

# 1. Inline the always-on rule files in registry order.
{
  echo "$START_MARKER"
  echo ""
  while IFS= read -r rel; do
    [ -n "$rel" ] || continue
    f="$SCRIPT_DIR/$rel"
    if [ -f "$f" ]; then
      cat "$f"
      echo ""
    else
      echo "Warning: $f referenced by the registry but not found, skipping" >&2
    fi
  done <<< "$RULE_IMPORTS"
  # Codex-only instructions: keep these out of the shared RULES.md import chain.
  cat "$CODEX_MD"
  echo ""
  echo "$END_MARKER"
} > "$BLOCK_FILE"

# 2. Insert/replace the block in the project's AGENTS.md.
if [ ! -f "$AGENTS_MD" ]; then
  echo "-- creating AGENTS.md"
  cp "$BLOCK_FILE" "$AGENTS_MD"
elif grep -qF "$START_MARKER" "$AGENTS_MD"; then
  echo "-- updating existing ai-dev-kit block in AGENTS.md"
  awk -v start="$START_MARKER" -v end="$END_MARKER" -v blockfile="$BLOCK_FILE" '
    $0 == start {
      while ((getline line < blockfile) > 0) print line
      close(blockfile)
      skipping = 1
      next
    }
    $0 == end && skipping { skipping = 0; next }
    skipping { next }
    { print }
  ' "$AGENTS_MD" > "$AGENTS_MD.tmp"
  mv "$AGENTS_MD.tmp" "$AGENTS_MD"
else
  echo "-- appending ai-dev-kit block to AGENTS.md"
  { echo ""; cat "$BLOCK_FILE"; } >> "$AGENTS_MD"
fi

echo "==> AGENTS.md updated: $AGENTS_MD"
