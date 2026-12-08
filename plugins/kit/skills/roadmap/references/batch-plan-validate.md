# Batch Plan Validate

Orchestrates `superpowers:writing-plans` / `superpowers:brainstorming` (or another doc-producing skill) across a **queue of tasks**, so the user reviews N plans/specs one at a time through the Plannotator approval pattern (`rules/skills/document-approval.md`, no native Plan Mode), without being interrupted by blocking questions until drafting is done.

Drafting and validation are decoupled: **Phase 1 always drafts the entire queue** (a full roadmap can be dozens of tasks), while **Phase 2 validates at most 3 tasks per invocation**. Progress across both phases is persisted in a **queue state file**, so the user can validate 3 tasks, go implement them, and re-invoke this reference later — it resumes exactly where it left off instead of re-drafting or re-validating anything.

**REQUIRED BACKGROUND:** the underlying skills for each task are `superpowers:writing-plans` and `superpowers:brainstorming` — this reference only adds the queue/phase orchestration around them. Storage/naming (the per-task `docs/<feature-slug>/steps/<step-slug>/` folder) is governed by `roadmap/SKILL.md` — read it before drafting anything. Read the project overrides for the underlying skills (`.claude/rules/skills/writing-plans.md`, `.claude/rules/skills/brainstorming.md`) if the current project has them.

Use this reference for a roadmap's remaining steps, or an explicit list of independent tasks. For a generic "continue the roadmap" request that doesn't specify documentation vs. implementation, use `references/resuming-work.md` first — it decides whether this reference or `references/executing-checkpoints.md` applies.

## When to Use

- The user wants several related planning/spec documents produced and reviewed in sequence (a roadmap's remaining steps, a list of independent tickets, etc.).
- NOT for a single plan/spec — use `writing-plans`/`brainstorming` directly.
- NOT when the tasks aren't independent enough to draft without resolving cross-task decisions first — resolve that dependency with the user before starting the queue.

## Input

Ask the user (if not already given) which of these the task queue comes from:

1. **Roadmap file** — parse top-level unchecked `- [ ]` checklist items as queue entries; task id = the item's label/number (e.g. `B4`, `C`); step-slug = the slug for that task's `docs/<feature-slug>/steps/<step-slug>/` folder (`roadmap/SKILL.md`). If the step folder already has a `-design.md`, pass it as context to the drafting skill instead of redrafting it.
2. **Explicit list** — the user names the tasks directly in the request.

Confirm which of these three per-task drafting modes to use — the user may override per task:

- **`writing-plans`** (plan directly) — default when an approved design already exists or the step needs no architectural decision.
- **`brainstorming` → `writing-plans`** (design, then auto-chain into a plan once approved) — default for any task without settled architecture, when the plan is wanted now.
- **`brainstorming`, design-only** (design, no follow-up plan pass) — use when implementation plans will be written later, just-in-time, per step (see `references/executing-checkpoints.md`). This is the mode `roadmap/SKILL.md` → `## Workflow Recipe` uses for Phase 2 of the roadmap workflow: validate every step's spec now, write plans later.

The queue state file's `drafting skill` column records which of the three was chosen per task: `writing-plans`, `brainstorming`, or `brainstorming (design-only)`.

Planning is two-stage (`rules/skills/writing-test-plans.md`, then `rules/skills/writing-plans.md`). When a task's plan touches test-worthy layers, its drafting pass first produces the test plan (with its reviewer loop) in the same step folder, then the implementation plan that references its test IDs; a task with no test-worthy layer skips the test plan. The reviewer loop runs inline like the rest of drafting.

## Queue state file

**Path:** `tmp/reports/batch-plan-queue.md` (falls back to the session scratchpad directory if the project has no `tmp/` artifacts convention — same rule as the decision log below). One state file tracks one active queue.

**Format:**

```markdown
# Batch Plan Queue

Source: <roadmap file path, or "explicit list">
Default drafting skill: writing-plans

## Tasks

| id | title | step folder | drafting skill | draft path | target path | status | notes |
|----|-------|-------------|-----------------|------------|-------------|--------|-------|
| B4 | ... | docs/feature/steps/b4-name/ | writing-plans | tmp/drafts/b4-name.md | docs/feature/steps/b4-name/2026-08-13-b4-feature.md | ready-for-validation | |
| C  | ... | docs/feature/steps/c-name/ | brainstorming | docs/feature/steps/c-name/2026-08-13-c-name-design.md | docs/feature/steps/c-name/2026-08-13-c-name-design.md | ready-for-validation | |
| D  | ... | docs/feature/steps/d-name/ | writing-plans | (none) | (none) | blocked | needs decision on X |
```

**Statuses** (in order): `queued` → `drafted` (has assumptions, needs Phase 1.5) → `ready-for-validation` (Phase 1.5 done or no open questions) → `validated` (Phase 2 approved). `blocked` is a terminal state for tasks that couldn't be drafted at all (see Phase 1) until the blocker is resolved.

### On every invocation, before building a queue

Run `status <slug>` first (see `references/sync-and-isolate.md`). Leave steps reported as in flight out of the queue.

1. Check whether `tmp/reports/batch-plan-queue.md` already exists.
2. **If it doesn't exist** — build a fresh queue as described in Input, write the state file with every task as `queued`, then proceed to Phase 1.
3. **If it exists and its `Source` matches the current request** (same roadmap file, or same explicit list) — this is a resume. Do not rebuild the queue or re-run Phase 1/1.5 for tasks already `ready-for-validation` or `validated`. Reconcile new tasks:
   - If the roadmap source now has unchecked `- [ ]` items not present in the state file, **ask the user via `AskUserQuestion`** whether to append them to the end of the queue (as `queued`) or ignore them for this run. Never silently add or silently drop them.
   - Any tasks still `queued`/`drafted`/`blocked` from an interrupted prior run are finished first (Phase 1/1.5) before Phase 2 resumes.
4. **If it exists but its `Source` doesn't match** the current request:
   - If every task in it is already `validated` — treat it as stale/completed, tell the user, and offer to delete it and start a fresh queue for the new request.
   - Otherwise — stop and ask the user via `AskUserQuestion` whether to resume the existing (unfinished, different-source) queue, or archive/discard it and start a new one. Never overwrite silently.

**Write to the state file after every phase transition** — a task's row is updated the moment its status changes (see Phase 1/1.5/2 below). The resumability model depends on this file always reflecting the true state, not just being written at the end.

### Cleanup

Once every row in the state file is `validated`, delete `tmp/reports/batch-plan-queue.md` and the decision log (if empty of unresolved entries) — the queue's job is done. Individual draft/plan files are *not* deleted here; they follow their own skill's lifecycle (`writing-plans`/`brainstorming` delete their plan/spec files after implementation is verified, per project rules).

## The Three Phases

```dot
digraph phases {
    rankdir=LR;
    "Resume check\n(state file)" [shape=box];
    "Phase 1\nDraft all\n(no Plan Mode)" [shape=box];
    "Phase 1.5\nResolve logged\nquestions" [shape=box];
    "Phase 2\nValidate next ≤3\n(Plannotator loop)" [shape=box];
    "Resume check\n(state file)" -> "Phase 1\nDraft all\n(no Plan Mode)" -> "Phase 1.5\nResolve logged\nquestions" -> "Phase 2\nValidate next ≤3\n(Plannotator loop)";
}
```

### Phase 1 — Draft all (no approval session)

For each queue task still `queued` or `drafted`, run the chosen drafting skill **inline** so you can intercept its blocking questions. Write the implementation plan to `tmp/drafts/<task-slug>.md` and record its future step-folder target `YYYY-MM-DD-<ticket>-<name>.md` separately. For design drafts, use the step-folder path `YYYY-MM-DD-<step-slug>-design.md`. Open the Plannotator sessions in Phase 2.

**Design-only mode:** if the task's drafting mode is `brainstorming (design-only)`, stop after the design doc is drafted — do not run the auto-chain `writing-plans` pass that the plain `brainstorming` mode runs. The task is ready for Phase 2 validation with just the design (which carries the step's requirements and success criteria).

For a roadmap with state, run `mark <id> --roadmap <slug> --status spec-drafted` for a drafted design. Keep draft paths in the queue. Register documents with `mark` once their approved files have been saved.

Whenever the drafting skill would normally stop and ask the user a blocking question:

- **Don't ask.** Append the question to the decision log (path below): task id, the question, the context, and the default assumption you're using instead.
- Mark that assumption inline in the draft itself: `[ПРЕДПОЛОЖЕНИЕ, требует подтверждения]` / `[ASSUMPTION, needs confirmation]`.
- Keep drafting the same task to completion, then move to the next task.

If a task can't be drafted at all without an answer (a hard blocker, not an assumption-able gap): log it as `BLOCKING` in the same file and skip to the next task — it gets raised first in Phase 1.5.

**After each task finishes drafting**, update its row in the queue state file: set `step folder`, `draft path`, and `target path`, and set `status` to `ready-for-validation` (no open questions) or `drafted` (has `[ASSUMPTION]` markers pending Phase 1.5). If the task is a hard blocker (per the `BLOCKING` rule above), set `status` to `blocked` and fill `notes` with a one-line reason.

Phase 1 always covers the entire queue in one pass — there is no cap on how many tasks get drafted. The 3-task cap applies only to Phase 2 (see below).

**Decision log path:** if the project has a `tmp/` artifacts convention (check its `CLAUDE.md`/`.claude/rules`), use `tmp/reports/batch-plan-decisions.md`; otherwise use the session scratchpad directory. One section per task: `## <task-id>\n- question: ...\n- context: ...\n- assumption used: ...`.

### Phase 1.5 — Resolve logged questions

Once every task has a draft, go through the decision log **one task at a time**, in queue order, using `AskUserQuestion`. For each answered question: update the draft (remove the `[ASSUMPTION]` marker, apply the decision), mark the log entry resolved. Tasks with no log entries are skipped silently.

After each answered question, update that task's row in the state file: clear `notes`, set `status` to `ready-for-validation`.

### Phase 2 — Validate next batch (Plannotator loop)

Take the next batch of up to **3** tasks with `status: ready-for-validation`, in queue order (this is the validation batch cap — independent of how many tasks Phase 1 drafted). Starting from the first task in the batch, and only moving to the next after the current one is approved:

1. Use the existing implementation-plan draft in `tmp/drafts/<task-slug>.md`. For design drafts, make a copy there. For a pre-existing `ready-for-validation` implementation-plan row with the draft already at its final target, copy it once to the stable temporary path and record the old target's SHA-256 in the queue. If an old queue already published the pending plan as `plan-drafted`, correct this legacy entry by editing `roadmap-state.json` directly: clear its `planPath` and restore `spec-validated`, `spec-drafted` or `not-started` as appropriate. `mark` only advances status.
2. For an implementation plan, generate the `implementation` selection per `rules/skills/document-approval.md`. Before every show — the first and each repeated one after Phase 1.5/revision edits — run the mandatory sidecar review of the changed draft per `rules/skills/document-approval.md` → «Автоматическое ревью перед показом»: `--type=design` for design drafts, `--type=test-plan` for standalone test plans, `--type=plan` for implementation plans (skipped only when `documents.skipDocReview.<spec|testPlan|plan>` is `true`). Post that selection in chat and open the same file in Plannotator with the approval gate and version history. For designs and standalone test plans, show the full draft.
3. If annotations arrive, release the implementation-plan selection, apply feedback to the same full draft, and repeat step 2. On dismissal, release the selection and retain the draft.
4. On `approved`, use the `save` command from `rules/skills/document-approval.md` for an implementation plan. Pass the recorded old target SHA-256 as the last argument only for a migrated row. If save fails, keep the queue row pending and resolve the error before marking it approved. For a design, write the approved draft to its target path.
5. After saving, release the selection, remove the temporary draft, and set the queue row to `validated`. For a validated design, run `mark <id> --roadmap <slug> --status spec-validated --spec <path>`. For an approved implementation plan, use `--status plan-drafted --plan <path>` and include `--test-plan <path>` when a separate test plan was approved. Re-check the estimate. Record a revised estimate with `--manual <min-max> --agent <min-max> --basis <spec-validated|plan-drafted>`, which also refreshes the tags and estimate table. Flag steps with `agent.max > 7д` for splitting. Return to step 1 for the next task.

### After the batch

Once every task in the current batch (≤3) is `validated`, **stop this run** — do not automatically start the next batch. Report to the user:

- How many tasks in the whole queue are now `validated` vs. still `ready-for-validation`/`blocked`.
- That re-invoking this reference on the same source will resume validation from the next batch automatically (Phase 1/1.5 are skipped for already-drafted tasks).

If the batch emptied the queue (no `ready-for-validation` tasks left and none `blocked`), run the Cleanup step from the state-file section instead of reporting a remaining count.

## Quick Reference

| Phase | Approval session? | Stops for user? | Output |
|---|---|---|---|
| Resume check | No | Only if source mismatch or new tasks found | Existing queue reused, or fresh one started |
| 1 — Draft (all) | No | Never (logs instead) | N draft files + decision log + state file updated |
| 1.5 — Resolve | No | Yes, once per open question, in order | Drafts updated, log entries closed, state file updated |
| 2 — Validate (≤3/run) | Yes, per task | Yes, via Plannotator, per task | Up to 3 approved plan/spec files, state file updated |

## Common Mistakes

- **Opening a Plannotator session during Phase 1.** Breaks the "draft all without stopping" goal — every session blocks until the user decides.
- **Asking a blocking question mid-Phase-1.** Defeats the point of batching; log it instead and keep moving.
- **Showing different versions in chat and Plannotator.** Use the same selection in both places.
- **Validating tasks out of order, or starting task N+1's Phase 2 before task N is approved.** Phase 2 is strictly sequential within a batch.
- **Delegating Phase 1 drafting to a subagent.** You lose the ability to intercept its blocking questions — drafting must run inline.
- **Rebuilding the queue without checking for an existing state file first.** Always check `tmp/reports/batch-plan-queue.md` before drafting anything — a matching-source file means resume, not restart.
- **Validating more than 3 tasks in one invocation.** The cap moved from Phase 1 to Phase 2 — it now limits validation batches, not drafting.
- **Auto-starting the next validation batch after the current one is approved.** Phase 2 stops after ≤3 approvals and reports the remainder; it does not chain batches automatically.
- **Editing the draft's real target path during a Phase 2 revision round instead of the `tmp/drafts/` file.** Breaks the version diff — apply Plannotator feedback to the draft file only, and write to the target path once, on `approved`.
- **Forgetting to update the state file after a status change.** Resumability depends on the file reflecting reality at every phase transition, not just at the end of a run.
- **Silently adding or dropping newly-appeared roadmap tasks on resume.** Always ask via `AskUserQuestion` when the source has unchecked items not yet in the state file.
- **Publishing the implementation-plan draft in the step folder.** Keep it in `tmp/drafts/` until approval. Save the full approved plan alongside its design under `docs/<feature-slug>/steps/<step-slug>/`.
