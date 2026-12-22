---
name: roadmap
description: >-
  Use for anything involving a roadmap (a phased multi-checkpoint plan under docs/<feature-slug>/): creating one, continuing it, taking the next checkpoint, batch-drafting its steps — «дорожная карта», «возьми следующую задачу в роадмапе», «пройтись по роадмапу». Single entry point, routes to its references.
---

# Roadmap

## Overview

A roadmap turns one oversized idea into a **persistent, checkpointed decomposition**: a document with checkable steps, each step small enough to ship independently without leaving the app broken, each step traceable to a ticket. It is not a bigger spec — a spec describes one coherent change; a roadmap describes an ordered sequence of changes and the state between them.

This skill is the single trigger for everything roadmap-related. It owns storage/naming/state-file conventions (below — shared by every reference file) and routes to the right reference for the actual process:

| Situation | Read |
|---|---|
| Writing a brand-new roadmap | `references/writing.md` |
| Generic "let's continue the roadmap" — unclear whether that means more documentation or starting implementation | `references/resuming-work.md` |
| User names a specific checkpoint/task and asks to take/start it | `references/executing-checkpoints.md` |
| User wants to take several independent checkpoints at once, each in its own worktree and agent session | `references/parallel-launch.md` |
| Batch-drafting and validating several steps' specs/plans (from this roadmap, or an explicit list of tasks) | `references/batch-plan-validate.md` |
| Fresh default branch, open-PR state overlay (incl. stackable checkpoints), hiding other roadmaps in the branch (shared by all of the above) | `references/sync-and-isolate.md` |

**Before working on an existing roadmap**, use `status` as described in `references/sync-and-isolate.md`. Use `pick` when starting a checkpoint.

Read only the reference the situation calls for — they all assume this file's storage/naming/state-file conventions as shared background, so don't re-derive them per reference.

**Hard rule, no exceptions:** the roadmap file itself, every design/spec doc, and every implementation plan produced under this skill (directly or via `superpowers:brainstorming` / `superpowers:writing-plans`) is written entirely in Russian — headings, prose, and task descriptions alike — regardless of what language the request came in. Code blocks, identifiers, file paths, and ticket ids stay in their original form. Implementation plans keep the superpowers markup in English (`### Task N: <русское название>` headings — parsed by the `task-brief` script — plus checkboxes and `Step`/`Files`/`Interfaces`/`Global Constraints` labels). A project's own `rules/skills/writing-plans.md` / `rules/skills/brainstorming.md` override, if present, states the same rule — this is not conditional on that file existing.

## Инструмент

Run `node <base>/../../tools/roadmap/cli/main.mts <команда>`, where `<base>` is this skill's base directory. The CLI returns JSON by default and supports `--text` for readable output.

| Command | Purpose |
|---|---|
| `validate [<slug>]` | Check steps, estimates, dependencies and consistency with state |
| `init <slug>` | Create state from the roadmap checklist |
| `estimate [<slug>]` | Recompute estimate tags and totals from state |
| `status [<slug>]` | Find ready, blocked, in-flight and stackable checkpoints |
| `pick <id>` | Create the work branch, isolate the roadmap and print the `flow start` command |
| `launch <id,id,id> --roadmap <slug>` | Take up to three independent ready checkpoints at once: one worktree, branch and agent session each (Orca when available, otherwise `git worktree`); `launch --forget <id>` drops a stale launch record |
| `close <id>` | Archive plans and close the checkpoint before creating its PR; on the last step it also deletes the roadmap in the same working tree |
| `mark <id> --roadmap <slug>` | Register documents, record revised estimates, and set or clear external blockers (`--blocked-by`, `--unblock`) |
| `finish <slug>` | Fallback: remove a completed roadmap that is already on the default branch (it was closed without the in-PR cleanup) |

The agent decides how to decompose the work, sets estimate ranges, and writes the specs, test plans and implementation plans.

## Workflow Recipe

A roadmap-sized feature moves through three phases, each handled entirely by one reference here — no separate orchestrator needed:

- **Phase 1 — Roadmap:** `references/writing.md`. Analyzes the feature, decomposes it into checkpoints (Core Principle: the app stays buildable after every step), writes the roadmap. The feature's goals and requirements live in the roadmap's own `Context` section — there is no separate PRD document.
- **Phase 2 — Per-step spec, validated:** `references/batch-plan-validate.md` over the roadmap's checklist, with the per-task drafting mode set to **`brainstorming`, design-only** — no implementation plan is produced yet. Result: for every step, a validated design/spec (`brainstorming`) that also carries the step's requirements and success criteria, reviewed through the Plannotator approval loop (`rules/skills/document-approval.md`, no native Plan Mode).
- **Phase 3 — Implementation plan per step, just-in-time:** `references/executing-checkpoints.md`, invoked when a step is actually picked up for work. It finds the step's approved spec and writes, at that point — not earlier — first the test plan (`rules/skills/writing-test-plans.md`, with its reviewer loop; skipped when the step has no test-worthy layer), then the implementation plan (`superpowers:writing-plans`) that references the test plan's IDs, so both reflect the repo state at the moment work starts, not whatever it looked like when the roadmap was first decomposed.

Do not write every step's implementation plan upfront in Phase 2 — that is what the design-only mode in Phase 2 exists to prevent.

## Storage

- Location: `docs/<feature-slug>/` at the repo root. The roadmap, state and step designs are Git-tracked until `close` of the last step deletes the completed roadmap. Step plans and test plans stay local: the kit's installer gitignores them, and `launch` copies them into the new worktree.
- The first step of a new roadmap runs without `pick`, in the working tree where the roadmap was created: its PR brings `docs/<feature-slug>/` into the base branch. `pick` and `launch` work after that PR is merged.
- Writing here uses Plannotator approval without native Plan Mode, same as `brainstorming`/`writing-plans` (`rules/skills/document-approval.md`).

## Storage Precedence

The step-folder storage defined above (`docs/<feature-slug>/steps/<step-slug>/...`; the step design is git-tracked until close-out or cleanup, step plans stay local) takes precedence over any project-level general storage override for `writing-plans`/`brainstorming` (e.g. "save plans/specs to the project root, delete after implementation") **for any artifact that belongs to a roadmap step**. A project's plan/spec storage override still applies as-is to standalone, non-roadmap plans and specs written outside a roadmap step context — this precedence rule only carves out roadmap-step artifacts specifically. `references/writing.md` already states that a project's own conventions win over its defaults when they conflict; this section is the explicit exception to that for step-level artifacts.

## No PRD documents

A roadmap and its steps carry no PRD. Feature-level goals, current/target state, and hard constraints live in the roadmap's `Context` section; a step's requirements and success criteria live in its design/spec (`-design.md`) under a dedicated requirements section. Do not create `*-prd.md` files at either level.

## File naming

| File | Purpose |
|---|---|
| `docs/<feature-slug>/YYYY-MM-DD-<feature-slug>-roadmap.md` | The roadmap itself. Each checkpoint/step is a top-level checkbox: `- [ ] <TICKET> <short name>`. Use the project's real issue-tracker prefix (e.g. `SCB-NNN`); before a ticket exists, use the literal placeholder `TBD` in its place. Optional tags at the end of the line: `(est: ...)`, then `(depends: ...)` (tags: `references/state-dependencies-estimates.md`). |
| `docs/<feature-slug>/roadmap-state.json` | Machine-readable progress state for every checkpoint — see `references/state-dependencies-estimates.md`. |
| `docs/<feature-slug>/steps/<step-slug>/YYYY-MM-DD-<step-slug>-design.md` | Step spec — the step's requirements, success criteria, and architectural decision, when it needs one (from `brainstorming`). |
| `docs/<feature-slug>/steps/<step-slug>/YYYY-MM-DD-<ticket>-<name>-tests.md` | Test plan for the step (from `rules/skills/writing-test-plans.md`): what each test verifies, by layer. Absent when the step has no test-worthy layer. |
| `docs/<feature-slug>/steps/<step-slug>/YYYY-MM-DD-<ticket>-<name>.md` | Detailed implementation plan for the step (from `writing-plans`), referencing the test plan's test IDs. |

Each step gets its own folder under `docs/<feature-slug>/steps/`, named by the step's own slug (e.g. `steps/general-information/`) — not a bare number. All of a step's docs (spec, test plan, plan) live together in that folder; a step with no architectural decision to make has only a plan (and test plan), just no `-design.md`.

## State, dependencies, estimates

The state file `docs/<feature-slug>/roadmap-state.json`, the `(depends: ...)` / `(est: ...)` tags, `blockedBy` and the estimate totals are described in `references/state-dependencies-estimates.md`. The CLI (`init`, `mark`, `estimate`, `validate`, `status`) maintains them, so read it before editing the state or the tags by hand, writing estimates or judging whether a step is blocked.

## Commit policy

Roadmap, state and step designs are committed by the same rules as other changes (`rules/base/git-and-commits.md`), together with the step's work: every non-ignored change under this roadmap's `docs/<feature-slug>/` belongs to that commit. Step plans and test plans are never committed.

## When a roadmap is fully checked off

`close` of the last checkpoint deletes the roadmap in the same working tree, so the removal goes into the same PR; nothing more to run after the merge. `finish <slug>` is only a fallback. See "Finish the roadmap" in `references/executing-checkpoints.md`.
