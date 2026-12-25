# Log time to Jira

Runs after `references/after-merge.md` moved the task (`result: done`), or when the user asks to log time («спиши время по ABC-123»). Never blocks or undoes the merge. Run from the project root.

1. `node <base>/../../tools/jira/cli/main.mts worklog <KEY>`: `skipped`, `reason: disabled` → say nothing and stop.
2. `mkdir -p tmp/time && node <base>/../../tools/forgejo/cli/main.mts pr timeline --key <KEY> > tmp/time/<KEY>-timeline.json`
3. Preview:
   ```bash
   node <base>/../../tools/jira/cli/main.mts worklog <KEY> --timeline tmp/time/<KEY>-timeline.json
   ```
   `skipped`, `reason: stack-open` → say that time is logged after the last PR of the task is merged, stop. `reason: no-pulls` → say that there are no merged PRs of this task, stop. `entries` is empty → say that everything is already logged, stop.
4. Show the table and ask «Записать?»:
   ```
   <KEY>, списать в Jira:
     Разработка          5h 30m
     Разбор замечаний    1h 15m
     Ожидание ревью      6h
   ```
   Under the table always name the source of each part (`sources`) and show `firstMark`, `firstCommit`, `estimate` and `note`; `estimate: null` means no commit data. Show `warnings` when not empty; the user picks the number. `missing` has `development` → there is no data: ask for the minutes or skip.

   The user may correct the numbers. Anything but an explicit yes → stop.
5. Run the command of step 3 with `--confirm`, plus `--rework-minutes` / `--waiting-minutes` / `--dev-minutes` for the corrected numbers. `status: written` → say what was logged. `status: dry-run` → say that nothing was written and ask whether to repeat with `--no-dry-run`.

Non-zero exit → show stderr and offer to retry: repeating is safe, written entries are skipped. Exit code 2 → the Jira session expired: `jira login`.
