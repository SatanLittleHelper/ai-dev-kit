# Default Branch, Open PRs and Isolation

**Required background:** `roadmap/SKILL.md`, especially "Инструмент", and `references/state-dependencies-estimates.md` ("Dependencies").

## Status

Run `status [<slug>]` before choosing work. It refreshes `origin/<default>`, reports how far the current branch is behind and overlays open PRs from GitHub or Forgejo. It identifies ready, blocked, in-flight and stackable checkpoints and reports the branch and PR that form a stackable checkpoint's base. If PR sync is skipped, surface the reason from the response.

## Pick and close

`pick <id> --roadmap <slug>` creates the branch from the selected base, fills in `stepFolder` when needed and prints the `flow start` command. It hides other roadmaps when it can configure isolation and records its settings in the current worktree's Git directory. Existing user isolation stays in effect.

`close <id> --roadmap <slug>` releases isolation created by `pick` when the recorded settings still match the active ones. Check the command's warnings if isolation stays enabled.
