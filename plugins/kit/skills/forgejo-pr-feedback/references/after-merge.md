# After the merge

Runs only after `pr merge <N> --confirm` exited with code 0 and printed `merged: true` — a separate command, never chained to the merge with `;` and never run when the merge failed or was only a dry run. The CLI refuses to start without `--stack-open`, which exists only in that output. Runs after every successful `pr merge <N> --confirm`, wherever it was offered (the table of step 1 or of step 7), before «What next» (step 7 of `SKILL.md`). It moves the Jira task to «Тестирование» and hands it to the tester: for a bug (by the issue type on the card) that is the **reporter** of the issue, for every other type `jira.testerEmail`. When the PR was one of a stack of PRs of the same task, the move happens only after the last one is merged: the CLI decides, not you. It never blocks the merge and never undoes it. All the logic (issue key, issue type, assignee, the move) lives in the `jira` CLI; this section only runs it and reports.

1. `pr get <N>` → `headRef` and `title`; `stackOpen` is the array from the `pr merge --confirm` output (open PRs of the stack above the merged one that belong to the same Jira task; PRs of other tasks in the stack are already left out by the CLI, so pass the array as is), joined with commas, e.g. `43,44`; an empty array → pass `--stack-open ""` (the flag is mandatory).
2. Run (quote the title for the shell as one argument):
   ```bash
   node <base>/../../tools/jira/cli/main.mts after-merge --head-ref <headRef> --title "<title>" --stack-open <stackOpen>
   ```
   It obeys `jira.dryRun`. stdout is one JSON line; branch by `result`:

| `result` | What to do |
|---|---|
| `skipped`, `reason: no-jira` | The project does not use Jira. Say nothing, go to step 7 of `SKILL.md`. |
| `skipped`, `reason: stack-open` | Say «<key>: в стеке ещё открыты #<open через запятую>, перевод в «Тестирование» после слияния последнего», go to step 7 of `SKILL.md`. Do not move the task. |
| `skipped`, `reason: no-key` | Say «В PR нет ключа задачи Jira, перевод в «Тестирование» пропущен», go to step 7 of `SKILL.md`. |
| `needs-tester-email` | Ask the user once «Email тестировщика, которого назначить исполнителем?» with the option «Без смены исполнителя». An email → run the same command again with `--tester-email <email>` (the CLI saves it as `jira.testerEmail`). «Без смены исполнителя» → run it again with `--no-assignee`. |
| `done`, `status: transitioned` or `already-in-testing` | Say «<key> → «Тестирование»» and, when the JSON has `assignee`, «исполнитель <assignee>». |
| `done` with `isBug: true`, `status: transitioned` or `already-in-testing` | First check `pr files <N>`: if every changed file is a test (frontend e2e/unit specs and their fixtures/helpers — no production code), the PR fixes nothing functional for a manual re-check, so **do not offer a comment for the tester** — go to step 7 of `SKILL.md`. Otherwise, after the line above, offer a comment for the tester: «что исправлено, как проверить, с какой сборки перепроверять», written from the PR description and diff. Show its **full text in the chat** and post it only after the user confirms (`jira comment <key> --body-file <file>`). |
| `done`, `status: dry-run` | Say that the move was only checked; ask the user whether to repeat it with `--no-dry-run`; yes → run it again with that flag. |

After a row with result: done (status transitioned or already-in-testing) follow worklog.md, then go on.

3. Non-zero exit code → show stderr and say that the PR is merged but Jira is not updated. Ask the user whether to retry; yes → run the same command again (repeating is safe: when the status has already changed, it only assigns). When stderr says the assignee was not set or the reporter was not found (a bug), ask whom to assign and rerun with `--tester-email <email>` (for a bug it is used once and not saved) or `--no-assignee`. Exit code 2 means the Jira session expired: tell the user to run `node <base>/../../tools/jira/cli/main.mts login`.
