# Batch Plan Validate

Orchestrates `superpowers:writing-plans` / `superpowers:brainstorming` (or another doc-producing skill) across a **queue of tasks**, so the user reviews N plans/specs one at a time through the Plannotator approval pattern (`rules/skills/document-approval.md`, no native Plan Mode), without being interrupted by blocking questions until drafting is done.

Drafting and validation are decoupled: **Phase 1 always drafts the entire queue** (a full roadmap can be dozens of tasks), while **Phase 2 validates at most 3 tasks per invocation**. Progress across both phases is persisted by the **`queue` commands**, so the user can validate 3 tasks, go implement them, and re-invoke this reference later — it resumes exactly where it left off instead of re-drafting or re-validating anything.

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

Pass the choice as `--mode` (`writing-plans`, `brainstorming`, `design-only`) to `init`, or per task to `set`.

Planning is two-stage (`rules/skills/writing-test-plans.md`, then `rules/skills/writing-plans.md`). When a task's plan touches test-worthy layers, its drafting pass first produces the test plan (with its reviewer loop) in the same step folder, then the implementation plan that references its test IDs; a task with no test-worthy layer skips the test plan. The reviewer loop runs inline like the rest of drafting.

## Queue commands

The queue is kept by `node <base>/../../tools/roadmap/cli/main.mts queue <command>`, where `<base>` is «Base directory for this skill». Never edit its state file (`tmp/reports/batch-plan-queue.json`) by hand.

| Command | Purpose |
|---|---|
| `init <slug> [--mode writing-plans\|brainstorming\|design-only] [--exclude <id,id>]` | start the queue from the roadmap's open steps, or resume it |
| `init --list <id,id>` | the same for an explicit list |
| `status` | tasks and unanswered questions |
| `set <id> --status <status> [--draft <path>] [--target <path>] [--folder <path>] [--mode …] [--reason …]` | record a transition |
| `drop <id>` | remove a task the user no longer wants |
| `ask <id> --question … --assumption … [--context …]` | log a question instead of asking it now |
| `answer <number> --answer …` | record the user's answer |
| `next` | the next batch to validate |

Statuses: `queued` → `drafted` → `ready-for-validation` → `validated`; `blocked` (needs `--reason`) goes back to `queued`. The command refuses other transitions, keeps a task with an unanswered question out of validation, and deletes the state once every task is `validated`.

Before `init`, run `status <slug>` (see `references/sync-and-isolate.md`) and pass steps reported as in flight to `--exclude`. On `needs-input`, ask the user the returned question and rerun with the flag it names; never decide for them. If `init` returns `stale` ids (steps closed or removed in the roadmap), tell the user and `drop` them on their word. `init` of an existing queue is a resume: continue from the statuses it returns, finishing `queued` and `drafted` tasks before validating.

## Phases

### Phase 1 — Draft all (no approval session)

For each `queued` task run the chosen drafting skill **inline**, so you can intercept its blocking questions. Write an implementation plan to `tmp/drafts/<task-slug>.md` and record its step-folder target `YYYY-MM-DD-<ticket>-<name>.md`; a design draft uses the step-folder path `YYYY-MM-DD-<step-slug>-design.md`. In `design-only` mode stop after the design. For a roadmap with state, run `mark <id> --roadmap <slug> --status spec-drafted` for a drafted design.

When the drafting skill would stop to ask a blocking question:

- Don't ask. Log it with `queue ask` and the default you use instead.
- Mark that assumption in the draft: `[ПРЕДПОЛОЖЕНИЕ, требует подтверждения]`.
- Finish the task, then move on.

A finished draft: `set <id> --status ready-for-validation --draft … --target …`, or `--status drafted` when it has open questions. A task that cannot be drafted at all: `--status blocked --reason …`; raise those first in Phase 1.5.

### Phase 1.5 — Resolve logged questions

When every task has a draft, take the unanswered questions from `queue status` one task at a time, in queue order, and ask the user. For each answer: update the draft (remove the assumption marker, apply the decision), run `answer`, then set the task `ready-for-validation`.

### Phase 2 — Validate next batch (Plannotator loop)

Take the tasks returned by `next` (at most 3 per invocation). Validate them in that order, moving on only after the current one is approved:

1. Use the implementation-plan draft in `tmp/drafts/<task-slug>.md`; for a design draft, make a copy there.
2. For an implementation plan, generate the `implementation` selection per `rules/skills/document-approval.md`. Before the first show run the mandatory sidecar review of the draft per `rules/skills/document-approval.md` → «Автоматическое ревью перед показом»: `--type=design` for design drafts, `--type=test-plan` for standalone test plans, `--type=plan` for implementation plans (skipped only when `documents.skipDocReview.<spec|testPlan|plan>` is `true`). Post that selection in chat and open the same file in Plannotator with the approval gate and version history. For designs and standalone test plans, show the full draft.
3. If annotations arrive, release the implementation-plan selection, apply feedback to the same full draft, and re-show without a new agent review — until `approved` the document stays in the user loop; do not start or offer a sidecar re-review. On dismissal, release the selection and retain the draft.
4. On `approved`, use the `save` command from `rules/skills/document-approval.md` for an implementation plan. If save fails, keep the task `ready-for-validation` and resolve the error before marking it approved. For a design, write the approved draft to its target path. If the text changed by user annotations after the agent review, offer the user a re-review of the approved version per that rule — run it only with their consent.
5. After saving, release the selection, remove the temporary draft, and run `queue set <id> --status validated`. For a validated design, run `mark <id> --roadmap <slug> --status spec-validated --spec <path>`. For an approved implementation plan, use `--status plan-drafted --plan <path>` and include `--test-plan <path>` when a separate test plan was approved. Re-check the estimate. Record a revised estimate with `--manual <min-max> --agent <min-max> --basis <spec-validated|plan-drafted>`, which also refreshes the tags and estimate table. Flag steps with `agent.max > 7д` for splitting. Return to step 1 for the next task.

### After the batch

Stop after the batch: do not start the next one. Report how many tasks are `validated` and how many remain, and that invoking this reference again on the same source resumes from there.

## Common Mistakes

- **Opening a Plannotator session during Phase 1**, or asking a blocking question mid-drafting: log it and keep moving.
- **Delegating Phase 1 drafting to a subagent.** You lose the ability to intercept its questions.
- **Showing different versions in chat and Plannotator.** Use the same selection in both places.
- **Editing the target path during a revision round.** Apply feedback to the `tmp/drafts/` file and write the target once, on `approved`.
- **Publishing an implementation-plan draft in the step folder** before approval.
