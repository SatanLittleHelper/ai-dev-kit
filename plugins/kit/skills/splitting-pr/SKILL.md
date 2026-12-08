---
name: splitting-pr
description: >-
  Use when a large uncommitted diff has piled up on a branch and needs to be split into a chain
  of small, safe, sequential PRs — explicit triggers include "разбей PR", "слишком большой PR",
  "раздели изменения на несколько PR", "split this PR", "too many files in one PR". Retroactive
  only: it acts on a diff that already exists, never on work not yet started. Splits the diff
  into stacked branches/PRs, each capped at 15 business-logic files (assets/docs excluded from
  the cap) unless breaking the cap is the only way to keep coupled files together. Does not run
  its own build/lint/test — that's left to the project's own pre-push hook. Tracks progress in a
  JSON state file (deleted automatically once the split completes) so the split survives session
  restarts and no file from the original diff is ever silently dropped.
---

# Splitting PR

Turns one large uncommitted diff into a stacked chain of small PRs. Retroactive only: with no uncommitted diff, say so and stop. The tool owns the file list, the state, the nothing-lost check and local git (backup branch, block commits, block branches). You own grouping, approval, review, push and PR creation.

CLI: `node <base>/../../tools/split-pr/cli/main.mts <command>`, where `<base>` is this skill's base directory. JSON by default, `--text` for people. Exit codes: `0` done, `1` done only partly, `2` refused. On `needs-input` ask the user the question with its options. Do not edit the state file by hand and do not work around a refusal.

Start with `status` and tell the user what it found before acting. `found: false` means a new split.

## Plan

1. `init --base <branch>`: ask the user for the base if it is not obvious.
2. Read the diff and write the blocks to a JSON file under `.claude/pr-split/`. Array order is stack order: a block may depend only on itself and earlier blocks.
   `[{"commitMessage": "...", "reason": "...", "files": ["..."], "notes": {"path": "..."}, "capExceededReason": null}]`
   Keeping coupled files together outranks the cap of 15 logic files; to exceed it, name the coupling in `capExceededReason` and point it out to the user. Commit messages follow `rules/base/git-and-commits.md`; they are approved here, once, and become the PR titles.
3. `plan <file>`, then open the returned plan file in Plannotator with the approval gate. `approved` → `approve`. Annotations → change the JSON, run `plan` again, reopen the same plan file. Dismissed → stop.

## Block loop (`next` from `status`)

- `commit` → `commit`.
- `plan` with blocks already drafted → the plan file is gone: run `plan` again and get it approved.
- A partial `commit` (exit `1`) or a refused `reviewed` → show the user the difference, fix the commit, then `reviewed`. `review-again` → the branch moved after the review: check the commits with the user, review the last commit again, then `reviewed`. `switch` → check out the returned `branch` first. Never run `reviewed` for a commit that was not reviewed.
- `review` → review exactly the last commit (`plannotator-review` with `--git --diff-type last-commit`; the default diff would include the later blocks). Apply fixes with `commit --amend [--add <new file>]` and review again. With nothing to fix, ask the user whether to continue, then `reviewed`.
- `pr` → `git push -u origin <head>`, then create the PR with the returned `route`, `base`, `head` and `title`; the body is written by the PR flow. `github`: `gh pr create`. `forgejo`: the Forgejo API with `$FORGEJO_TOKEN`, never print its value. `manual`: ask the user to open the PR and paste the URL. Then `record-pr <url>`.

A rejected pre-push hook is the only build check of a block: show its output and let the user decide (fix with `commit --amend`, or re-plan the blocks that have no commit with `plan`). Never use `--no-verify`. This skill runs no build, lint or tests of its own.

After the last `record-pr`, show the user the returned summary. Delete the blocks JSON file you wrote. The `<branch>_backup` branch stays: it is the user's to delete.
