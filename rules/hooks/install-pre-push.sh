#!/usr/bin/env bash
# Idempotently installs the flow-guard block into the current repository's pre-push git hook: refuses a push
# until the simplify, check, local-test and review stages of the branch's flow task are closed. Existing hooks
# are kept; the hook directory comes from `git rev-parse --git-path hooks` (core.hooksPath and worktrees aware).
#
# Usage: bash .claude/ai-dev-kit/rules/hooks/install-pre-push.sh

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
git rev-parse --show-toplevel >/dev/null 2>&1 || { echo "Error: run this inside a git repository (project root)." >&2; exit 1; }
cd "$(git rev-parse --show-toplevel)"

HOOKS_DIR="$(git rev-parse --git-path hooks)"
# husky: core.hooksPath указывает на .husky/_ — каталог, который husky генерирует при npm install и который
# игнорируется git'ом, поэтому блок туда пропал бы. Пользовательский хук проекта лежит в .husky/pre-push,
# его husky запускает сам; блок дописываем к нему, как к любому чужому хуку.
if [ "$(basename "$HOOKS_DIR")" = "_" ]; then
  node "$SCRIPT_DIR/install-pre-push.js" "$(dirname "$HOOKS_DIR")/pre-push" "$SCRIPT_DIR/pre-push-block.sh" --husky
else
  node "$SCRIPT_DIR/install-pre-push.js" "$HOOKS_DIR/pre-push" "$SCRIPT_DIR/pre-push-block.sh"
fi
