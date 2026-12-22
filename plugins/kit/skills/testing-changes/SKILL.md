---
name: testing-changes
description: Use when the user asks to test the current changes by hand — "протестируй изменения", "проведи тестирование", "проверь изменения руками", "test my changes", "manual QA" — or before declaring a branch done. Requires project infrastructure (DB, Redis, proxy) to be up already.
---

# Testing Changes

## Overview

Manual end-to-end test run of the current branch: analyze the changes, write a test plan, start every app, run the tests, show a report only if something is not cleanly passed, stop what this run started, delete the test plan and the report. **The test plan is written and saved before anything starts, but it is not sent for approval; nothing this run started outlives the run.**

## Tool

`node <base>/../../tools/test-run/cli/main.mts <command>`, where `<base>` is this skill's «Base directory for this skill». The answer is JSON with `result`:

- `ok`: continue.
- `needs-input`: ask the user the `question` (or find the value it asks for in the code), then repeat.
- `blocked`: a precondition failed. Tell the user the `reason`; do not work around it.
- `failed`: part of the work did not happen. Show the `reason` and its data.

## Phases

| # | Phase | Command | Read |
|---|---|---|---|
| 0 | Preconditions | `preflight` | `references/environment.md` § Preconditions |
| 1-2 | Analyze changes and task documents, write and save the test plan | `inspect` | `references/test-plan.md` |
| 3 | Check the browser and the Max login, start all apps | `browser-check`, `start` | `references/environment.md` |
| 4 | Run the tests, record actual vs expected | — | `references/execution.md` |
| 5 | Count the results. All passed without notes or skips: no report, go to 6. Otherwise write the report and show it through Plannotator; the apps keep running while the user reviews | `summary` | `references/report.md` |
| 6 | Stop the apps: no report was needed, it is approved, the review is dismissed, or the run is aborted. Without a report or on approval also remove the run's documents | `stop`, `cleanup` | `references/environment.md` § Teardown |

Read each reference when you reach its phase, not upfront.

## Hard rules

- The test plan and the report are written in Russian (code, commands, identifiers stay as-is).
- The test plan is not sent for approval: no Plan Mode, no waiting. Write it, save it, run it.
- Never start infrastructure. If it is down, stop and say what is down.
- API → `curl`. Frontend → Playwright (the backend is covered through the page's own requests). Max bot or Max mini app → the web version of Max only. Автоматизированные тесты здесь не запускаются: существующие e2e-спеки не включаются в план — набор проверяют pre-push и CI.
- Start and stop apps only through `start` and `stop`: the whole monorepo, without asking which. Never override env vars or add `NODE_TLS_REJECT_UNAUTHORIZED=0`. Never end the session while apps of this run are up.
- `cleanup` runs only after a clean pass (`showReport: false`) or report approval, without asking. Dismissed review or abort: run `stop` and delete nothing.
- Never fix code, commit, or push during a test run. Report failures; fix only on request.
- Playwright runs headless; open a visible window only for the Max login (`references/environment.md`). Logging in is the user's job: never type a phone number or a code.
- When a script fails in a visible browser window where the user has logged in, do not close the window: fix the script and continue in the same window.
- Shell: no `cd`, no `sleep` chains, one check per call.

## Project config

Project values live in `.claude/dev-conventions.json` under `testing` (schema in `references/environment.md`). No such block: `preflight` takes the `start:*` scripts; show them in the plan and offer to save them to the config.

## Common mistakes

| Mistake | Fix |
|---|---|
| Starting apps before the plan is written and saved | `start` takes the saved plan |
| Killing processes by hand | Run `stop`; show the user what it could not stop |
| Reporting "passed" without actual results | Every test gets expected vs actual; `summary` refuses a test without a result |
