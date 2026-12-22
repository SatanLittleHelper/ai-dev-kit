# State file, dependencies and estimates

## State File

`docs/<feature-slug>/roadmap-state.json` tracks progress across the whole roadmap — which checkpoints have a spec, a validated spec, a plan, are implemented, or are closed — so progress doesn't rely on markdown checkboxes alone. Keep the state file Git-tracked until `close` of the last step deletes the roadmap.

```json
{
  "feature": "<feature-slug>",
  "roadmapPath": "docs/<feature-slug>/<date>-<feature-slug>-roadmap.md",
  "steps": [
    {
      "id": "A1",
      "title": "...",
      "ticket": "TBD",
      "dependsOn": [],
      "estimate": {
        "manual": { "min": 1, "max": 3 },
        "agent": { "min": 0.5, "max": 1 },
        "basis": "initial",
        "actualDays": null
      },
      "stepFolder": "docs/<feature-slug>/steps/<step-slug>/",
      "status": "not-started",
      "specPath": null,
      "testPlanPath": null,
      "planPath": null
    }
  ]
}
```

`estimate` is `null` for a step with no estimate (older state files without the field stay valid). See `## Estimates` for its meaning. The state file has no timestamp: the time of a change is in git, and a shared field would conflict between parallel branches. Older files that still carry `updatedAt` stay readable; the field disappears on the next write.

`status` is one of, in order: `not-started` → `spec-drafted` → `spec-validated` → `plan-drafted` → `implemented` → `closed`. For a step with no design doc (drafted with `writing-plans` directly, or a step that needs no architectural decision), the `spec-*` stages are skipped — status goes straight from `not-started` to `plan-drafted` with `specPath: null`.

`blockedBy` is an optional list of external things a step waits for (`["analyst"]`; `null` means absent). It is not a lifecycle stage: the schema rejects `"status": "blocked"`. Set it with `mark <id> --roadmap <slug> --blocked-by "analyst, PR #305"` (comma-separated, at least one source; it replaces the whole list), clear it with `--unblock`.

A step that is neither closed nor in-flight and has a non-empty wait is `blocked`, with the sources in `waitingFor`, and `pick` refuses it. The wait is read from main, except when stacking on an open PR that closes the outstanding dependencies: then the step's record in that PR's branch decides — `[]` allows stacking, a non-empty list blocks it, an absent key falls back to main. The branch record is a full copy, so a value it merely inherited at fork time also wins over a later change on main; rebase the PR branch if the wait changed after it forked.

`close` refuses a waiting step (it reads the working tree), and `validate` flags a wait on a closed step.

Who updates the file, and when:

- `init` creates the state from the roadmap checklist with dependencies, status and initial estimates.
- `mark` records draft and approved statuses through `plan-drafted`, registers saved documents and writes estimate revisions. Drafts stay in the local queue until approved.
- `flow`, started with `--step-dir`, registers approved document paths and advances the step through `implemented`.
- `close` ticks the checkbox, archives the plans, records the actual time and sets `closed` (no command writes a timestamp); on the last step it archives the design documents and deletes the roadmap artifacts instead of writing the state, in the same PR.
- `finish` is a fallback that removes the roadmap artifacts and finished local tasks of a roadmap already closed on the default branch.

## Dependencies

A checkpoint's markdown line may end with a machine-readable dependency tag: `(depends: <id>[, <id>...])`, listing the checkpoints that must be closed first. A bare `<id>` refers to a checkpoint **in the same roadmap**; `<feature-slug>:<id>` refers to a checkpoint in a **neighbouring roadmap** — `<feature-slug>` is the name of that roadmap's `docs/<feature-slug>/` folder. Omit the tag entirely when a checkpoint has no dependency — most checkpoints, especially ones in different steps that just wait on their own design, have none. Record external dependencies in the step's `blockedBy` (see `## State File`). They may also appear as free prose in the checkpoint's line or in the roadmap's `Context`/`Зависимости от ...` sections.

```markdown
- [ ] 1.1b — [backend] ... (Jira: ACD-59) (depends: 1.1a)
- [ ] A1 — [ui-kit] ... (Jira: TBD) (est: 1–2д / agent: 0.5–1д) (depends: ui-kit-e2e:B1, ui-kit-e2e:B2)
```

The optional `(est: ...)` tag (`## Estimates`) goes before `(depends: ...)`. An optional `(touches: <path>[, <path>…])` tag may follow `depends`; `launch` compares the paths of the checkpoints taken together (equal or nested paths overlap) and asks for confirmation before launching overlapping ones. An empty `(touches: )` is a `validate` problem.

`docs/<feature-slug>/roadmap-state.json` mirrors the same information machine-readably: every step entry gets a `"dependsOn": string[]` field (array of checkpoint ids, written exactly as in the tag — `"A1"` or `"ui-kit-e2e:B1"`; empty array when there's no dependency) — `references/writing.md` populates it straight from the markdown tags when creating the state file (see `## State File` above).

A checkpoint is **ready to pick up** when it is unchecked (`- [ ]`), every entry in its `dependsOn` is satisfied, and its `blockedBy` is empty or absent. A bare id is satisfied when that step has `status: "closed"` in this roadmap's `roadmap-state.json`. A `<slug>:<id>` entry is resolved against `docs/<slug>/roadmap-state.json` the same way, and:

- if `docs/<slug>/` no longer exists, it is **satisfied** — a fully checked-off roadmap is deleted (see "When a roadmap is fully checked off"), so absence means it finished;
- if the folder exists but has no state file, fall back to the dependency's checkbox in that roadmap's markdown (`- [x]` = satisfied);
- if the state file exists but has no step with that id, the reference is **broken**: treat the checkpoint as blocked and tell the user to fix the tag instead of guessing.

A blocked checkpoint is **stackable** when every unsatisfied dependency is `closed` in the branch of one open PR (or a chain of PRs) and its external wait is empty under the rules in `## State File`. Start it from that PR's head branch (see `references/sync-and-isolate.md` and `references/executing-checkpoints.md` step 3). On main, the dependency stays unsatisfied until the PR merges.

Cross-roadmap references are one-directional and read-only: a checkpoint never edits the other roadmap's files. Multiple checkpoints can be ready at once — that's exactly what makes them safe to parallelize. `references/executing-checkpoints.md` uses this to decide which checkpoint(s) it can offer, instead of always assuming strict top-to-bottom order.

## Estimates

Every checkpoint carries a rough time estimate in two flavours, so the roadmap answers "how long will this take" per step and as a whole. Estimates are deliberately coarse: a range, never a single number.

**Units and scale**

- Unit is a **day** ≈ 6 hours of focused work; tenths allowed (`0.5д`). Written as a range: `1–3д`.
- **manual** — one developer without AI, including writing tests and PR review.
- **agent** — calendar time of the step when worked with an agent, including the human's review and rework (not the agent's raw runtime).
- **Hard ceiling: `agent.max ≤ 7д` per step.** A step whose agent range goes past 7д is cut into several steps (each piece still leaves the app working — Core Principle in `references/writing.md`). Never round an oversized range down to fit and never leave the step uncut; propose the split and recompute the totals. This check runs when decomposing and on every estimate revision below.
- State assumptions (who executes, how familiar the stack is) in the roadmap's `Context` so the ranges can be re-judged later.

**Where it lives**

- Markdown: an optional tag before `(depends: ...)` — `depends` stays the last tag on the line:
  `- [ ] A2 — [backend] ... (Jira: TBD) (est: 1–3д / agent: 0.5–1д) (depends: A1)`.
  Keep the Latin `est:` / `agent:` keys so the tag stays parseable; prose stays Russian.
- `roadmap-state.json`: the step's `estimate` object (`## State File`). It is the source of truth for calculations; the markdown tag mirrors it, same as `dependsOn` mirrors `(depends: ...)`.
  - `basis` — at which point the range was last revised: `initial` → `spec-validated` → `plan-drafted`.
  - `actualDays` — real elapsed working days, written at close-out; stays `null` until then. Only recorded for calibration — no automatic correction factors.

**Totals** — derived, never stored: `estimate` and `status` print the sum, the remaining and the critical path computed from the per-step ranges (the roadmap document has no `## Оценка` table; an old one is left untouched and no longer maintained). Keeping totals out of the files is what lets parallel PRs merge without conflicts.

- **Sum** = Σmin–Σmax over all steps. Don't combine errors statistically — plain sum of ranges, marked as rough.
- **Critical path** = the chain of `(depends: ...)` inside this roadmap with the largest total `max`. Cross-roadmap dependencies (`<slug>:<id>`) are excluded.
- **Remaining** = the same sums over steps whose `status` is not `closed`.

**Revision**

- After Phase 2 approval (`references/batch-plan-validate.md`) and after the implementation plan is written (`references/executing-checkpoints.md` step 4): re-check the step's range against the now-detailed spec/plan, record the revised ranges with `mark --manual <min-max> --agent <min-max> --basis <basis>`. It updates the Markdown tag and totals.
- On a step split/merge, re-estimate the affected steps and run `estimate` to refresh the totals.
- At close-out `close` uses `flow time` for `actualDays`. Ask the user for a value if the command requests `--days`.
- A roadmap with no estimates (older one) keeps working; offer to add them once when it is next touched, don't force it.
