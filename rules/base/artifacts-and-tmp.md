# Ephemeral Workflow Artifacts

When using a multi-step workflow (planning, subagent-driven implementation, plan execution), route service files by type instead of dropping them wherever convenient:

- **Single-task specs, test plans and plans go in `tmp/docs/`** and are never committed. Documents of a roadmap step stay in its step folder (`kit:roadmap`).
- Everything else — reports, review packages, build/debug logs — goes in **typed `tmp/` subfolders** (`tmp/reports/`, `tmp/reviews/`, `tmp/logs/`, or whatever taxonomy fits the workflow), never `.git/`, the bare repo root, or an external temp directory.

**Cleanup:** inside a task `flow done pr` deletes the task's spec, test plan and plan once the PR exists. Documents written outside a task, or left by an abandoned one, are removed by hand — do not delete them on your own.

## Common Mistakes

| Mistake | Fix |
|---|---|
| A review/report file dropped in the repo root or `.git/` | Move to the right typed `tmp/` subfolder |
| A plan/spec written under `docs/` or committed | Keep it in `tmp/docs/` |
