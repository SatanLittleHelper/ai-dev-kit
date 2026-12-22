# Writing Roadmaps

**REQUIRED BACKGROUND:** `superpowers:brainstorming` — this reference reuses its dialogue discipline (one question at a time, propose 2-3 approaches, incremental section-by-section approval) and its native-Plan-Mode requirement. Read it first; this reference only covers what's different for a multi-step decomposition. Storage/naming (where the roadmap and each step's own spec/plan live) is governed by `roadmap/SKILL.md` — read it before writing anything to disk.

## When to Use

- User explicitly says "roadmap" / "дорожная карта", or describes a task spanning multiple releases/weeks/independent deployable chunks.
- The work has a target end-state, but getting there safely requires an ordered sequence of intermediate states, each one shippable on its own.

**Not for:** a task that fits one spec+plan cycle, even a large one — if there's no requirement that intermediate states be independently shippable, it's not a roadmap, it's a big plan. Use `brainstorming` → `writing-plans` directly.

## Core Principle: Every Step Must Leave the App Working

The one rule a roadmap adds on top of an ordinary decomposition: **after any single step merges, the app builds and runs — no broken imports, no half-migrated types, no dangling references.** This is what separates a roadmap step from an arbitrary chunk of a big diff. When ordering steps, ask "if we shipped only steps 1..N and stopped here, is the app in a valid state?" for every prefix. If the honest answer is no, steps are cut wrong — merge them or reorder, don't ship a broken intermediate.

Concretely this usually means: additive changes (new module, new table, dual-write) before destructive ones (removing the old path), and "read path still works during the transition" before "write path switches over."

## Process

1. **Approval via Plannotator, no native Plan Mode**, same as `brainstorming`/`writing-plans` (`rules/skills/document-approval.md`) — draft the decomposition in `tmp/drafts/`.
2. Explore project context; look for existing roadmap documents in the project to match its established structure/location convention (a project's own rules — including any personal/local override file — take precedence over the defaults below).
3. There is no PRD: the feature's problem, current/target state, and hard constraints go into the roadmap's own `Context` section (`roadmap/SKILL.md` → `## No PRD documents`).
4. Ask clarifying questions **one at a time** (current state, target state, hard constraints, whether releases have fixed dates or are just logical checkpoints) — same discipline as `brainstorming`.
5. Propose the **target-state architecture** (2-3 approaches, lead with a recommendation) — this is the end-state design, not the step-by-step path yet.
6. Decompose into steps, applying the Core Principle above. For each step, decide:
   - **Flat entry vs. nested step folder:** a step simple enough to state in a few lines stays a checklist item directly in the roadmap; a step carrying its own architectural decisions gets its own folder `docs/<feature-slug>/steps/<step-slug>/` holding that step's design doc (`brainstorming`) and, once worked, its own implementation plan (`roadmap/SKILL.md` naming). Don't default to nesting everything — most steps should be flat until they're actually picked up.
   - **Ticket granularity:** one ticket per checkpoint, or several tightly-coupled checkpoints grouped under one ticket — decide per step based on how independently each checkpoint is actually worth tracking; annotate the choice inline (`Jira: TBD` per checkpoint, or one `Jira: TBD` for the group) so the reader sees the grouping, not just guesses it.
   - **Estimate:** give each checkpoint a coarse range in two flavours — `manual` (one developer, no AI) and `agent` (with an agent, including human review) — as an `(est: 1–3д / agent: 0.5–1д)` tag (`references/state-dependencies-estimates.md` → `## Estimates`). If `agent.max` goes past 7д, the step is too big: cut it into several steps (each still leaving the app working) instead of keeping or rounding the range. State the estimating assumptions in `Context`.
   - **Dependencies:** for each checkpoint, decide which other checkpoints must be closed before it can start — ids from this same roadmap, or `<feature-slug>:<id>` for a checkpoint in a neighbouring roadmap under `docs/` — and tag it `(depends: <id>[, <slug>:<id>...])` at the end of its checklist line (`references/state-dependencies-estimates.md` → `## Dependencies`); omit the tag when there's no dependency. Before writing a cross-roadmap id, check that `docs/<slug>/roadmap-state.json` exists and has that step. Don't mark every checkpoint as depending on the one before it "to be safe" — that defeats the point, which is showing which checkpoints can actually be worked in parallel.
7. Present the decomposition → open the draft for approval (`rules/skills/document-approval.md`) (same gate as `brainstorming`).
8. Save the roadmap and any step folders under `docs/<feature-slug>/`. Run `init <slug>`, then `estimate <slug>` and `validate <slug>` using the CLI described in `roadmap/SKILL.md`. The roadmap and state go to git with the PR of the first step (`roadmap/SKILL.md` → `## Storage`) and stay until `close` of the last step deletes the completed roadmap.
9. Self-review pass (placeholders, internal contradictions, the Core Principle check on step ordering, ambiguous checkpoints, `Context` actually states goals and constraints) — fix inline, no separate round.
10. Ask the user to review the written roadmap before proceeding.
11. After approval, offer to prepare Jira drafts and checkpoint plans in parallel from the same checklist (use `jira-writer` and `references/batch-plan-validate.md`), or save the roadmap for later. When the selected drafts are approved, offer to create them as one batch of subtasks of an existing parent, continue with another step, or defer. The batch workflow in `jira-writer/references/creating.md` checks the type and parent, presents the exact drafts for one confirmation, and writes verified keys to both roadmap files.

## Existing roadmaps

For a legacy Markdown roadmap without state, run `init <slug>`. Commit the generated state; push it and merge it into the default branch on the user's request, through the project's usual review process. Then run `status <slug>` and `pick <id> --roadmap <slug>`.

## Roadmap Document Template

```markdown
# Роадмап: <feature>

## Context
Problem, current state, target state, hard constraints, why this needs decomposition (not just a big plan).

## Архитектура (целевая)
End-state architecture — not per-step.

## Шаги                                    <- use this section for a two-level roadmap
### Шаг A — <name>
Папка шага: docs/<feature-slug>/steps/<step-slug>/   <- only if step A got its own folder (design/plan)
- [ ] A1 — ... (Jira: TBD / real ticket id) (est: 1–2д / agent: 0.5–1д)
- [ ] A2 — ... (Jira: TBD) (est: 2–3д / agent: 1д) (depends: A1)   <- optional depends tag (always last), only when A2 truly needs A1 closed first

## Список задач                            <- use this instead of Шаги for a flat roadmap
- [ ] <ticket-or-TBD> — [domain] Title — what changes (est: ...) (depends: ...)


## Сквозные риски                          <- optional, mainly useful for the two-level form
Cross-cutting risks that span more than one step (per-step risks live in that step's own folder).

## Verification
A roadmap carries no code — verification happens per-checkpoint, in that checkpoint's own implementation plan.
```

## Quick Reference

| Decision | Rule |
|---|---|
| Roadmap vs. big plan | Roadmap only if intermediate states must independently ship |
| Step ordering | Every prefix of shipped steps must leave the app working |
| Requirements | No PRD — goals and constraints in the roadmap's `Context`, step requirements in the step's design doc |
| Flat item vs. nested step folder | Nest (`docs/<feature-slug>/steps/<step-slug>/`) only when the step needs its own architectural decision; its own plan gets added there once the step is picked up |
| Ticket granularity | Per-step judgment call, annotated inline, not silently assumed |
| Dependencies | `(depends: <id>, <slug>:<id>...)` — `<slug>:` points into a neighbouring roadmap — only when truly needed — lets `references/executing-checkpoints.md` offer parallel checkpoints instead of forcing document order |
| Estimates | `(est: <min>–<max>д / agent: <min>–<max>д)` per step; `agent.max ≤ 7д`, otherwise cut the step; totals are computed by `estimate`/`status`, not stored |
| Touched paths | optional `(touches: <path>[, <path>…])` after `(depends: …)`; `launch` warns when two checkpoints taken together share a path |
| Save location | `docs/<feature-slug>/`, Git-tracked until `close` of the last step |
| After approval | Ask before starting ticket-drafting/plan-drafting — never auto-start |

## Common Mistakes

- **Writing the whole roadmap as one big spec with headings instead of checkable steps.** Loses the progress-tracking purpose — every step needs its own `- [ ]`.
- **Cutting a step so the app breaks between merges** (e.g. removing the old code path before the new one is proven) — violates the Core Principle; reorder or merge the steps instead.
- **Batch-asking all clarifying questions in one message.** Breaks the `brainstorming` dialogue discipline this reference inherits — one question at a time.
- **Writing a PRD anyway.** The flow has no PRD documents — put goals and constraints in `Context`, step requirements in the step's design doc.
- **Nesting every step into its own folder "to be safe."** Most steps are simple enough to stay a flat checklist line; over-nesting produces a pile of near-empty step folders nobody reads.
- **Inventing Jira ticket numbers.** Keep `TBD` until Jira returns a key and the batch verifies its parent.
- **Deleting the roadmap by hand.** `close` of the last step removes it in the same PR; `finish` is only for roadmaps that were closed without that.
- **Auto-starting ticket/plan drafting right after `approved`.** Design approval isn't "start coding" — ask how to proceed, same reasoning as after any other Plan Mode exit.
- **A single number instead of a range.** Gives false precision; always `min–max`, in both flavours (manual and agent).
- **Leaving a step with `agent.max > 7д` uncut.** The ceiling is a decomposition check, not a suggestion — split the step (and keep every piece shippable) rather than keep or round the range.
- **Leaving stale step tags after splitting a step.** Run `estimate` after updating state; it refreshes the `(est: …)` tags and prints the totals.
- **Tagging every checkpoint as depending on the previous one "to be safe."** Defeats the purpose of `(depends: ...)` — only tag a real dependency; checkpoints with no real dependency should be tag-free so `references/executing-checkpoints.md` can actually offer them in parallel.
