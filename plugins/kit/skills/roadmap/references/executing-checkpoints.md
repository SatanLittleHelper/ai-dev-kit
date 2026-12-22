# Executing Roadmap Checkpoints

Drives one roadmap checkpoint from "find it" to "check it off": locate the roadmap, pick the first unfinished checkpoint, branch correctly, agree on an implementation mode, then close out (checkbox + cleanup) once done.

**REQUIRED BACKGROUND:** `roadmap/SKILL.md` (file locations/naming used below, including the per-step `steps/<step-slug>/` folder). Implementation itself is delegated to `superpowers:writing-plans`, `superpowers:subagent-driven-development`/`superpowers:executing-plans`, or `sidecar-implement` — this reference sequences them, it doesn't replace them.

Use this reference when the user names a specific checkpoint/task and asks to take/start it. For a generic "continue the roadmap" request that doesn't specify implementation vs. documentation, use `references/resuming-work.md` first — it decides whether this reference or `references/batch-plan-validate.md` applies.

## Process

### 0. Read synchronized status

Run `status [<slug>]` (see `references/sync-and-isolate.md`). If the roadmap has no state, follow "Existing roadmaps" in `references/writing.md`.

### 1. Select the roadmap

Use the named slug if given. If `status` lists several eligible roadmaps and the request does not identify one, ask the user to choose.

### 2. Select the checkpoint

Use the requested checkpoint if it is `ready` or `stackable`, or if it is `in-flight (локально)` on the branch you are on (the session was started by `launch`, see `references/parallel-launch.md`). Otherwise offer eligible steps from `status` and label stackable ones «стек на PR #N». If several are eligible, ask which to take. Report what blocked steps are waiting on. If all steps are closed, see "Finish the roadmap" below. For a checkpoint marked `Jira: TBD`, stop before `pick` and ask whether to prepare a Jira task through `jira-writer` or proceed without a ticket. A session started by `launch` already has its key: when the prompt names `--ticket <KEY>`, skip this question and pass the key to `pick`. A prompt that says the work is ticket-less (`launch --no-ticket`) is the user's explicit choice: skip the question, call `pick` without `--ticket` and use `--no-tracker`. Choosing a checkpoint or not mentioning Jira is not consent to use the ticket-less route. If the user chooses Jira, follow `jira-writer`, get explicit confirmation before creating the issue, and use only the returned key. If no key is returned, stop and ask how to proceed. If the user chooses ticket-less work, only then use `--no-tracker`.

### 3. Pick the checkpoint

Run `pick <id> --roadmap <slug> --step-slug <step-slug> [--ticket <KEY>] [--branch <name>]`. After the user explicitly confirms creation through `jira-writer`, pass the returned key with `--ticket <KEY>`; this writes it to the roadmap and state in the new branch. After the user chooses ticket-less work, run without `--ticket`; the returned command uses `--no-tracker`. Follow the repository's branch naming rules. If the checkpoint or branch name is ambiguous, ask the user. Report the selected base and work branch. For a stacked checkpoint, use the PR target branch named in the response.

### 4. Hand over to task-flow

Run the `flow start` command printed by `pick` and follow the `task-flow` skill. In a session without the `flow` alias, use `node <base>/../../tools/flow/cli/main.mts` in its place.

- Existing approved documents are registered, not rewritten: if the step's `status` is `spec-validated` and `specPath` exists, run `flow skip spec --reason "approved: <specPath>"`; if it is `plan-drafted` (the documents were approved earlier, a saved file is the proof), do the same for `spec`, then `flow skip test-plan --reason "approved: <testPlanPath>"` when `testPlanPath` is set (otherwise `combined: …`) and `flow skip plan --reason "approved: <planPath>"`, and continue from the method question. The registered file's path and hash become the stage's evidence, so a later edit resets the stages. A `spec-drafted` design is not an approval: write the spec through the flow instead. A step that is `implemented` goes straight to close-out.

Once the plan is written, re-check the range and record any revision with `mark <id> --roadmap <slug> --manual <min-max> --agent <min-max> --basis plan-drafted`. If `agent.max` exceeds 7д, propose splitting the checkpoint before implementation.

### 5. Let the flow finish the work

Follow the current `flow` package. When `review` is done and `pr` is pending, close the checkpoint as directed by the package.

### 6. Close out the checkpoint

Run `close <id> --roadmap <slug>` before creating the PR. The command checks review and document evidence, archives the plans with SHA-256 files, ticks the checkbox, updates the estimate, removes the original plans and any empty step folder, releases isolation created by `pick` and records `closed`. When it closes the last step of the roadmap, it also deletes the whole `docs/<slug>/` (roadmap, state, design documents) in the working tree instead of writing the state, so the removal goes into the same PR; every design document is copied to `tmp/archive/<slug>/<step>/` first, because it may never have been committed. It also forgets the finished local flow tasks of the other steps; the current task's flow state stays. Review the deletion with `--dry-run`. If the roadmap folder holds files the tool does not know, it stays and `close` warns. Otherwise design documents stay in the roadmap until the last step. Use `--dry-run` to preview. If the command asks for `--days`, obtain the actual value from the user.

Include the «оценка/факт» line from `close --text` in the PR description. Report the archive paths and any warnings to the user. Publish changes (push, PR) only on an explicit request or an approved `review` stage.

### Finish the roadmap

Normally there is nothing to do: `close` of the last step already removed the roadmap in the same PR. After checkpoints taken in parallel (`references/parallel-launch.md`) no branch sees the others closed, so run `finish` after the last of those PRs is merged. Use `finish` only when a roadmap was closed without it (for example with foreign files, or by an older version) and the closure has merged: run `finish <slug> --dry-run` to review the cleanup on the checked-out branch. Run `finish <slug>` on a branch that contains the verified commit. It rechecks the default branch, reports estimates and actuals, and removes the finished local flow state and roadmap artifacts.
