# Parallel Launch

Takes up to three independent ready checkpoints at once. Each gets its own worktree, branch and agent session; the user approves the documents in each session separately.

**Required background:** `roadmap/SKILL.md`, `references/executing-checkpoints.md`, `references/sync-and-isolate.md`.

## When to use

The user asks to take several checkpoints of one roadmap in parallel (for example "take steps 1–3 of acd-241"). One checkpoint at a time still goes through `references/executing-checkpoints.md`.

## Procedure (orchestrator session)

1. Run `status <slug>`. Only `ready` checkpoints can be launched; `blocked`, `closed`, `in-flight` (a PR or a local launch) and `stackable` ones are rejected, and one rejected checkpoint stops the whole launch.
2. Choose at most three checkpoints with the user. If a checkpoint has `Jira: TBD`, prepare the ticket through `jira-writer` first (explicit user confirmation) and pass the returned keys as `--ticket <id>=<KEY>[,<id>=<KEY>…]` (a single flag with comma-separated pairs; a key for a checkpoint outside the launch is rejected). If the user chooses to work without tickets (the project has no tracker, or they decline Jira), ask once and run `launch` with `--no-ticket`: every `Jira: TBD` checkpoint without its own `--ticket` key starts ticket-less, on the branch `<slug>-<id>`, and its session is told not to ask about Jira again (`pick` without `--ticket`, `flow start <id> --no-tracker`). Never pass `--no-ticket` on your own: not mentioning Jira is not consent (see `references/executing-checkpoints.md`).
3. Run `launch <id,id,id> --roadmap <slug> --dry-run` and show the plan. If checkpoints share files (`(touches: …)` tags), the command asks for confirmation; repeat with `--confirm-overlap` only on the user's word.
4. Run `launch` without `--dry-run`. If it returns `needs-input` asking for the agent, ask the user once, write the answer to the `launch.agent` key of `.claude/dev-conventions.local.json` (an Orca agent id from `orca agent installed`) and run the command again.
5. With Orca the sessions start by themselves, after the whole batch is created. With `git worktree` the command prints a `cd <path> && <agent> '<prompt>'` line per checkpoint; the user opens the sessions.

## In each launched session

Orca starts the sessions in two phases: `launch` first creates and verifies every worktree and publishes the launch records, and only then starts the agents (`orca agent launch`), so no session begins before the whole batch exists. If starting the agent of a checkpoint fails, the next agents are not started and the worktrees and records of the checkpoints without a running agent are rolled back; sessions already running stay. The session follows `references/executing-checkpoints.md` from step 3: `pick` recognises the branch recorded by `launch` and does not create it again, then `flow start`, the stages, `close` and the PR.

## After the work

- `status` drops a launch record when the checkpoint is closed on the default branch. A record whose worktree no longer exists is flagged; remove it with `launch --forget <id> --roadmap <slug>` (it does not delete the worktree or the branch).
- When the last checkpoint of the roadmap is merged through parallel branches, no branch sees the others closed, so the roadmap folder stays on the default branch. `status` and `estimate` then print a `finish <slug> --dry-run` hint; run `finish` after the last merge.
- Totals (sum, remaining, critical path) are computed by `estimate` and `status`; they are not stored in the roadmap, so parallel PRs do not conflict on them.

## Keeping parallel PRs mergeable

Two branches that edit adjacent lines of the roadmap file conflict in git even when the lines are different. Keep at least one description line (a sub-bullet) between checkpoint lines; the checkbox and the `(est: …)` tag of a checkpoint live on its own line, so descriptions between them keep parallel `close` and `mark` edits apart.

## Not supported yet

Stacking on an open PR, automatic cleanup of worktrees after the merge, starting agent sessions in `git` mode, and orchestrating all worktrees from one agent through subagents (approval gates need the user in each session).
